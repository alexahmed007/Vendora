import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import { AdminAlerts, platformEvents } from './core/alerts.js';
import { notifyAdmin } from './core/adminNotify.js';
import { ensureControlTenant } from './core/bootstrap.js';
import { logLine } from './core/log.js';
import { metricsJson, metricsPrometheus } from './core/metrics.js';
import { rssMb, startMemoryGuard } from './core/memoryGuard.js';
import { PluginHost } from './core/pluginHost.js';
import { startPlatformJobs } from './core/platformJobs.js';
import { SessionManager } from './core/sessionManager.js';
import { announceLinked } from './core/welcome.js';
import type { TenantContext } from './core/tenantContext.js';
import { registerPromptListener } from './ui/menuSession.js';
import { getAdapter } from './store/pluginStore.js';
import { createWeb } from './web/api.js';
import { BUILD, VERSION } from './version.js';

// Storage first. If a database is configured but unreachable, stop here (the host restarts us and shows the crash)
// instead of limping along on local files that disappear on redeploy.
const storage: string = await getAdapter().then((a) => a.name).catch((err: Error) => {
  logLine('error', 'fatal', `storage unavailable: ${err.message}`);
  return process.exit(1);
});
logLine('info', 'boot', `reseller-bot v${VERSION}${BUILD ? ` (${BUILD})` : ''} · node ${process.version} · storage: ${storage}`, { version: VERSION, build: BUILD || undefined, node: process.version, storage });

const sessions = new SessionManager();
const host = new PluginHost({ sessions });

host.bind(sessions);
const alerts = new AdminAlerts((text) => notifyAdmin(sessions, text), config.alertCooldownMin * 60_000);
// Menu taps must be heard on every socket, including after a reconnect.
sessions.on('socket', (_ctx: TenantContext, sock: any) => registerPromptListener(sock));

// A new customer's pairing code goes to the admin's own chat (and the console as a fallback).
sessions.on('pairingCode', async (ctx: TenantContext, code: string) => {
  const line = `🔗 Pairing code for *${ctx.id}* (${ctx.tenant.number}): *${code}*\nOn their phone: WhatsApp → Linked devices → Link with phone number.`;
  logLine('info', 'pairing', `${ctx.id}: ${code}`, { tenant: ctx.id });
  await notifyAdmin(sessions, line);
});

// Tell the admin the bot is up (handy after every deploy): once per process, a little after your own session connects,
// so the summary also shows how many customers came back.
let announced = false;
sessions.on('online', (ctx: TenantContext) => {
  if (announced || ctx.tenant.number !== config.adminNumber) return;
  announced = true;
  setTimeout(() => {
    const states = sessions.list().map((c) => `${c.id}: ${c.state}`).join(' · ');
    void notifyAdmin(sessions, `🟢 Bot online · v${VERSION}${BUILD ? ` (${BUILD})` : ''} · storage ${storage} · memory ${rssMb()}MB\nSessions ${sessions.list().length}/${config.maxSessions}: ${states}`);
  }, 45_000).unref();
});

// A customer connected for the very first time: welcome them and tell the admin (a few seconds in, once the session is settled).
sessions.on('linked', (ctx: TenantContext) => {
  setTimeout(() => void announceLinked(sessions, ctx).catch((err) => logLine('warn', 'welcome', `${ctx.id}: ${(err as Error).message}`, { tenant: ctx.id, error: (err as Error).message })), 5_000).unref();
});

// Problems the admin should hear about without opening anything (each at most once per hour, and a note when it clears).
sessions.on('reconnecting', (ctx: TenantContext, attempt: number) => {
  if (attempt >= config.alertReconnectAttempts) void alerts.raise(`reconnect:${ctx.id}`, `⚠️ *${ctx.id}* keeps failing to reconnect (${attempt} tries in a row). If it does not recover, try .admin restart ${ctx.id}.`);
});
sessions.on('online', (ctx: TenantContext) => void alerts.recovered(`reconnect:${ctx.id}`, `✅ *${ctx.id}* is back online.`));
platformEvents.on('ratelimit', (id: string) => void alerts.raise(`ratelimit:${id}`, `🛑 WhatsApp is rate-limiting *${id}*. Their posting is paused for 2 hours to protect the number.`));

sessions.on('halted', async (ctx: TenantContext, why: string) => {
  logLine('warn', 'halted', `${ctx.id}: ${why}`, { tenant: ctx.id, why });
  await notifyAdmin(sessions, `⚠️ *${ctx.id}* stopped: ${why}.`);
});

// ── Health and metrics endpoints (for the host and monitoring; expose no phone numbers) ──
const sessionCounts = () => {
  const list = sessions.list();
  return { running: list.length, online: list.filter((c) => c.online).length, max: config.maxSessions };
};
// /metrics can be protected with METRICS_TOKEN (Authorization: Bearer <token> or ?token=<token>). /health stays open
// so the host's own health check keeps working.
const sameToken = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length > 0 && x.length === y.length && timingSafeEqual(x, y);
};
const metricsAllowed = (req: http.IncomingMessage, url: URL): boolean => {
  if (!config.metricsToken) return true;
  const auth = String(req.headers.authorization ?? '');
  const given = auth.startsWith('Bearer ') ? auth.slice(7).trim() : (url.searchParams.get('token') ?? '');
  return sameToken(given, config.metricsToken);
};
const web = createWeb({ sessions });
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  try {
    if (await web(req, res, url)) return;
  } catch (err) {
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: (err as Error)?.message || 'Server error.' }));
    return;
  }
  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, version: VERSION, build: BUILD || undefined, storage, uptimeSec: Math.round(process.uptime()), rssMb: rssMb(), sessions: sessions.list().map((c) => ({ id: c.id, state: c.state })) }));
    return;
  }
  if (url.pathname === '/metrics') {
    if (!metricsAllowed(req, url)) {
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'www-authenticate': 'Bearer' });
      res.end(JSON.stringify({ ok: false, error: 'metrics token required' }));
      return;
    }
    const input = {
      sessions: sessionCounts(), memSoftMb: config.memSoftMb, memHardMb: config.memHardMb,
      tenants: sessions.list().map((c) => ({ id: c.id, online: c.online, state: c.state })),
    };
    if (url.searchParams.get('format') === 'prom') {
      res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
      res.end(metricsPrometheus(input));
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(metricsJson(input)));
    }
    return;
  }
  res.writeHead(404).end();
});
server.listen(config.port, () => logLine('info', 'server', `listening on ${config.port}`, { port: config.port }));

// ── Shutdown ────────────────────────────────────────────────────────────────
let shuttingDown = false;
async function shutdown(code: number): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logLine('info', 'shutdown', 'stopping sessions');
  await sessions.stopAll();
  server.close();
  setTimeout(() => process.exit(code), 1_500).unref();
}
process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));

// Log and carry on: one tenant's bug shouldn't take every customer down.
process.on('uncaughtException', (err) => logLine('error', 'uncaughtException', String(err?.stack ?? err)));
process.on('unhandledRejection', (err) => logLine('error', 'unhandledRejection', String((err as Error)?.stack ?? err)));

// ── Boot ────────────────────────────────────────────────────────────────────
await host.loadFromDir(new URL('./plugins/', import.meta.url));

startMemoryGuard({
  onPressure: (under) => {
    sessions.setAdmission(!under);
    void (under
      ? alerts.raise('memory', `🧠 Memory is high (${rssMb()}MB, soft limit ${config.memSoftMb}MB). New sessions are not admitted until it drops.`)
      : alerts.recovered('memory', `✅ Memory is back under the limit (${rssMb()}MB).`));
  },
  onCritical: async () => {
    // Tell the admin first (briefly: we are about to restart), then shut down. A non-zero exit makes the host restart us.
    await Promise.race([alerts.raise('memory-critical', `🔴 Memory hit the hard limit (${rssMb()}MB of ${config.memHardMb}MB). Restarting now; customers reconnect on their own.`), new Promise((r) => setTimeout(r, 3_000))]);
    await shutdown(1);
  },
});
setInterval(() => void sessions.enforcePlans(), config.planSweepMs).unref();
startPlatformJobs(sessions);

await ensureControlTenant();
await sessions.startAll();
await sessions.enforcePlans().catch((err) => logLine('error', 'sessions', `first plan check failed: ${(err as Error).message}`, { error: (err as Error).message })); // don't wait for the first timer tick
