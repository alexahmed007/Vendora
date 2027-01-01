// Stage 9 observability: counters, the /metrics endpoint, structured JSON logs (LOG_FORMAT=json) and the
// admin Problems screen. Fake sockets and local JSON files; one child process checks the HTTP endpoints.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

for (const v of ['MONGO_URL', 'POSTGRES_URL', 'MYSQL_URL', 'DB_URL']) {
  if (process.env[v]) { console.error(`Refusing to run: ${v} is set. Unset all database env vars.`); process.exit(1); }
}
process.env.DOTENV_CONFIG_PATH = '/nonexistent.env';
rmSync('./data', { recursive: true, force: true });
Object.assign(process.env, { ADMIN_NUMBER: '2348012345678', COMMAND_COOLDOWN_MS: '200', TIMEZONE: 'Africa/Lagos', LOG_FORMAT: 'text' });

const ROOT = process.cwd();
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const { config } = await import('../dist/config.js');
const { logLine } = await import('../dist/core/log.js');
const metrics = await import('../dist/core/metrics.js');
const { PluginHost } = await import('../dist/core/pluginHost.js');
const { TenantContext } = await import('../dist/core/tenantContext.js');
const { definePlugin } = await import('../dist/core/plugin.js');
const bs = await import('../dist/ui/menuSession.js');
const corePlugin = (await import('../dist/plugins/core.js')).default;
const adminPlugin = (await import('../dist/plugins/admin.js')).default;
const { addVendor } = await import('../dist/core/vendors.js');
const { processGroup } = await import('../dist/plugins/ingest.js');
const { addTarget } = await import('../dist/core/targets.js');
const { saveProduct, newProductId } = await import('../dist/core/catalog.js');
const { approveItems } = await import('../dist/core/approve.js');
const { updateSettings } = await import('../dist/core/settings.js');
const pub = await import('../dist/core/publisher.js');

setInterval(() => {}, 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 3000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (cond()) return true; await sleep(10); } return false; }
let LAST = () => '';
const must = async (cond, ms) => { if (!(await waitFor(cond, ms))) throw new Error(`timed out waiting for: ${cond.toString().slice(0, 150)}\n  last message: ${JSON.stringify(LAST().slice(0, 500))}`); };
let passed = 0; const ok = (n) => { passed++; console.log('  ✓', n); };

function capture(fn) {
  const lines = [];
  const save = { log: console.log, warn: console.warn, error: console.error };
  console.log = (...a) => lines.push(['info', a.join(' ')]);
  console.warn = (...a) => lines.push(['warn', a.join(' ')]);
  console.error = (...a) => lines.push(['error', a.join(' ')]);
  try { fn(); } finally { Object.assign(console, save); }
  return lines;
}

// ── fakes ─────────────────────────────────────────────────────────────────────
function fakeSock(userId) {
  const em = new EventEmitter();
  const sock = { ev: { on: (e, f) => em.on(e, f), off: (e, f) => em.off(e, f), emit: (e, p) => em.emit(e, p), removeAllListeners: () => em.removeAllListeners() }, user: { id: userId }, sent: [],
    async sendMessage(jid, content, opts) { const key = { id: `OUT${sock.sent.length + 1}`, remoteJid: jid, fromMe: true }; sock.sent.push({ jid, content, opts, key }); return { key, message: content }; } };
  return sock;
}
let seq = 0;
const msg = ({ chat, text, fromMe = false }) => ({ key: { id: `M${++seq}`, remoteJid: chat, fromMe }, message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'R' });
const up = (sock, messages) => sock.ev.emit('messages.upsert', { messages, type: 'notify' });
function tenant(sock, id, number = '2348022222222') {
  const ctx = new TenantContext({ id, number, status: 'active', plan: 't', expiresAt: null, createdAt: 0, sudo: [] });
  ctx.attach(sock); ctx.markOnline(); return ctx;
}

// ═══ A. log lines and the metrics store ════════════════════════════════════════
{
  metrics.resetMetrics();
  // text mode keeps the old "[tag] message" look, and a tenant log still starts with the tenant id
  config.logFormat = 'text';
  let out = capture(() => { logLine('info', 'log', 'connected', { tenant: 'acme' }); logLine('info', 'boot', 'started', { storage: 'file' }); });
  assert.deepEqual(out, [['info', '[acme] connected'], ['info', '[boot] started']]);

  // JSON mode: one object per line with ts, level, event, msg and structured fields
  config.logFormat = 'json';
  out = capture(() => logLine('info', 'item.created', 'new item', { tenant: 'acme', productId: 'p1', autoApproved: true }));
  assert.equal(out.length, 1); assert.equal(out[0][0], 'info');
  const line = JSON.parse(out[0][1]);
  assert.ok(!Number.isNaN(Date.parse(line.ts)), 'a valid ISO timestamp');
  assert.deepEqual([line.level, line.event, line.msg, line.tenant, line.productId, line.autoApproved], ['info', 'item.created', 'new item', 'acme', 'p1', true]);

  // warnings and errors are remembered (bounded, newest first) and counted
  assert.deepEqual(metrics.problemCounts(), { warn: 0, error: 0 });
  out = capture(() => { logLine('warn', 'post.retry', 'post retry: slow', { tenant: 'acme' }); logLine('error', 'post.failed', 'post failed: broke', { tenant: 't2' }); });
  assert.deepEqual(out.map((x) => x[0]), ['warn', 'error'], 'the level picks the console stream');
  assert.deepEqual(metrics.problemCounts(), { warn: 1, error: 1 });
  const recent = metrics.recentProblems();
  assert.deepEqual([recent[0].event, recent[0].tenant, recent[0].level], ['post.failed', 't2', 'error'], 'newest first, with the tenant');
  assert.equal(metrics.counter('errors'), 1); assert.equal(metrics.counter('warnings'), 1);
  for (let i = 0; i < 80; i++) metrics.noteProblem('warn', 'test.bulk', `w${i}`, 'acme');
  assert.equal(metrics.recentProblems(100).length, 50, 'the problem list is bounded');
  config.logFormat = 'text';

  // snapshot + Prometheus text
  metrics.resetMetrics();
  metrics.count('messages_received', 2);
  const input = { sessions: { running: 1, online: 1, max: 3 }, memSoftMb: 380, memHardMb: 460 };
  const j = metrics.metricsJson(input);
  assert.deepEqual([j.ok, j.version, j.counters.messages_received, j.counters.posts_sent, j.sessions.running, j.limits.memHardMb], [true, pkg.version, 2, 0, 1, 460]);
  assert.ok(j.memory.rssMb > 20 && j.memory.heapUsedMb > 0 && j.memory.externalMb >= 0, 'live memory gauges');
  const prom = metrics.metricsPrometheus(input);
  assert.match(prom, new RegExp(`reseller_build_info\\{version="${pkg.version.replace(/\./g, '\\.')}"\\} 1`));
  assert.match(prom, /# TYPE reseller_messages_received_total counter\nreseller_messages_received_total 2/);
  assert.match(prom, /reseller_sessions_online 1/); assert.match(prom, /reseller_memory_rss_bytes \d+/);
  ok('logs: text mode unchanged, LOG_FORMAT=json gives one JSON object per line with event/tenant fields; warn+error are counted and kept (bounded, newest first); metrics snapshot and Prometheus text');
}

// ═══ B. counters from real code paths, and the admin Problems screen ═══════════
{
  metrics.resetMetrics();
  const RES = config.adminNumber; const ME = `${RES}@s.whatsapp.net`;
  const sock = fakeSock(`${RES}:5@s.whatsapp.net`);
  const ctx = tenant(sock, 'ctl', RES);
  const sessions = { start: async () => ({}), stop: async () => {}, halt: async () => {}, get: () => undefined, list: () => [ctx] };
  const host = new PluginHost({ sessions });
  host.register(corePlugin); host.register(adminPlugin);
  host.register(definePlugin({ name: 'boom', priority: 200, onMessage: async (m) => { if (m.text === 'trigger-boom') throw new Error('kaboom'); } }));
  host.onSocket(ctx, sock); bs.registerPromptListener(sock);
  LAST = () => sock.sent.at(-1)?.content?.text ?? '';
  const say = (t) => up(sock, [msg({ chat: ME, fromMe: true, text: t })]);

  say('.ping');
  await must(() => /^pong · ctl/.test(LAST()));
  assert.ok(metrics.counter('messages_received') >= 1 && metrics.counter('messages_handled') >= 1, 'messages counted');
  assert.equal(metrics.counter('commands'), 1, 'the command is counted');

  say('trigger-boom');
  await must(() => metrics.counter('errors') >= 1);
  assert.equal(metrics.counter('errors'), 1);
  const p = metrics.recentProblems()[0];
  assert.deepEqual([p.level, p.event, p.tenant], ['error', 'plugin.error', 'ctl']);
  assert.match(p.msg, /boom\.onMessage: kaboom/);

  await sleep(600);   // .admin has a 500ms cooldown
  say('.admin');
  await must(() => /Customers/.test(LAST()) && /Problems/.test(LAST()));
  const no = (label) => new RegExp(`(\\d)️⃣\\s+\\*[^\\n*]*${label}`).exec(LAST())?.[1];
  assert.deepEqual([no('Customers'), no('System'), no('Billing'), no('Activity'), no('Message customers'), no('Refresh'), no('Problems')], ['1', '3', '4', '5', '6', '7', '8'], 'the new Problems option is appended last (8)');
  say('8');
  await must(() => /\*Problems\*/.test(LAST()) || /^Since start:/.test(LAST()));
  assert.match(LAST(), /Since start: \d+ message.* · \d+ command.* · 0 posts sent \(0 failed\)/);
  assert.match(LAST(), /Problems: 1 error · 0 warnings/);
  assert.match(LAST(), /• ❌ \d{2}:\d{2} · ctl · boom\.onMessage: kaboom/, 'the latest problem is shown with tenant and time');
  assert.match(LAST(), /\/metrics/);
  say('0'); await sleep(80);

  await sleep(600);
  say('.admin problems');
  await must(() => /🩺 \*Problems\*/.test(LAST()) && /boom\.onMessage: kaboom/.test(LAST()));
  await sleep(600);
  say('.admin status');
  await must(() => /Problems since start: 1 error · 0 warnings/.test(LAST()));
  ok('wiring + dashboard: messages/commands/plugin errors are counted; Admin menu gains 🩺 Problems as option 8 (older numbers unchanged); the screen and .admin problems show counts and latest problems with tenant and time; .admin status summarises them');
}

// ═══ C. posting and ingestion counters ════════════════════════════════════════
{
  metrics.resetMetrics();
  const mkShop = async (id) => {
    const sock = fakeSock('2348022222222:3@s.whatsapp.net');
    const ctx = tenant(sock, id);
    await addTarget(ctx, 'buyers@g.us', 'Lagos Buyers');
    await updateSettings(ctx, { gapMinSec: 1, gapMaxSec: 1, quietStart: 0, quietEnd: 0, watermarkEnabled: false });
    const p = { id: newProductId(), vendorChatId: 'v@g.us', vendorName: 'V', sender: '1', createdAt: 1, updatedAt: 1, status: 'new',
      media: [{ type: 'image', mimetype: 'image/jpeg', sha: `s-${id}`, mediaKey: 'k', directPath: `/p/${id}`, url: '', fileEncSha256: '', fileLength: 100 }, { type: 'image', mimetype: 'image/jpeg', sha: `s2-${id}`, mediaKey: 'k', directPath: `/p/${id}`, url: '', fileEncSha256: '', fileLength: 100 }],
      hashes: [], rawCaption: 'Kettle ₦10,000', parsed: [], cost: 10000, manualPrice: null, needsReview: false, reposts: 0, priceHistory: [], sourceMessageIds: [] };
    await saveProduct(ctx, p); await approveItems(ctx, [p.id]);
    return ctx;
  };
  // a successful post
  const ctxOk = await mkShop('shopok1');
  let r = await pub.runOnce(ctxOk, { sender: { sendGroup: async () => ['OUT1'], sendStatus: async () => [] }, rand: () => 0, notify: async () => {}, now: () => Date.now() + 10_000 });
  assert.equal(r.kind, 'sent');
  assert.equal(metrics.counter('posts_sent'), 1);
  assert.ok(metrics.recentProblems().every((x) => x.event !== 'post.sent'), 'a successful post is logged but is not a problem');
  // a post refused for good
  const ctxBad = await mkShop('shopbad1');
  r = await pub.runOnce(ctxBad, { sender: { sendGroup: async () => { throw new Error('not allowed to post there: 403 forbidden'); }, sendStatus: async () => [] }, rand: () => 0, notify: async () => {}, now: () => Date.now() + 10_000 });
  assert.equal(r.kind, 'failed');
  assert.equal(metrics.counter('posts_failed'), 1);
  const prob = metrics.recentProblems()[0];
  assert.deepEqual([prob.level, prob.event, prob.tenant], ['error', 'post.failed', 'shopbad1']);
  assert.match(prob.msg, /post failed: .*403 forbidden/);

  // ingestion: a new item whose photo cannot be fetched is still created; the skipped fingerprint is a warning
  const ctxIn = tenant(fakeSock('2348033333333:3@s.whatsapp.net'), 'shoping1', '2348033333333');
  await addVendor(ctxIn, 'vend@g.us', 'Vendor');
  const imgD = (sha) => ({ type: 'image', mimetype: 'image/jpeg', sha, mediaKey: 'k', directPath: `/p/${sha}`, url: '', fileEncSha256: '', fileLength: 100 });
  const grp = (sha, id) => ({ chatId: 'vend@g.us', sender: '2349011111111', items: [{ id, at: Date.now(), text: 'Kettle ₦10,000', media: imgD(sha) }], media: [imgD(sha)], caption: 'Kettle ₦10,000', quotedId: null, firstAt: Date.now(), lastAt: Date.now(), reason: 'quiet' });
  const download = async () => { throw new Error('media expired'); };
  let g = await processGroup(ctxIn, grp('sha-1', 'G1'), { download });
  assert.equal(g.kind, 'created');
  assert.equal(metrics.counter('items_created'), 1);
  assert.ok(metrics.recentProblems().some((x) => x.event === 'ingest.fingerprint' && x.tenant === 'shoping1'), 'the skipped fingerprint is reported');
  g = await processGroup(ctxIn, grp('sha-1', 'G2'), { download });
  assert.equal(g.kind, 'repost');
  assert.equal(metrics.counter('items_repost'), 1);
  ok('posting and ingest: sent / failed posts and created / re-posted items are counted; failed posts and skipped photo fingerprints appear as problems with the customer id');
}

// ═══ D. /metrics and JSON logs from a running bot ═════════════════════════════
{
  const clean = { ...process.env };
  for (const k of ['ADMIN_NUMBER', 'MONGO_URL', 'POSTGRES_URL', 'MYSQL_URL', 'DB_URL', 'NODE_ENV', 'NODE_OPTIONS', 'MAX_SESSIONS', 'TIMEZONE', 'GROQ_API_KEY', 'GEMINI_API_KEY', 'LOG_FORMAT', 'LOG_LEVEL']) delete clean[k];
  clean.DOTENV_CONFIG_PATH = '/nonexistent.env';
  const cwd = mkdtempSync(path.join(tmpdir(), 'rb-'));
  const port = 8256;
  const child = spawn('node', [path.join(ROOT, 'dist/index.js')], { cwd, env: { ...clean, ADMIN_NUMBER: '2348012345678', PORT: String(port), SESSION_START_STAGGER_MS: '200', LOG_FORMAT: 'json' } });
  let out = ''; child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (out += d));
  let health = null;
  for (let i = 0; i < 80 && !health; i++) { await sleep(250); try { health = await (await fetch(`http://127.0.0.1:${port}/health`)).json(); } catch { /* not up yet */ } }
  assert.ok(health, `no /health response; log:\n${out}`);
  const m = await (await fetch(`http://127.0.0.1:${port}/metrics`)).json();
  assert.equal(m.ok, true); assert.equal(m.version, pkg.version);
  assert.equal(typeof m.counters.messages_received, 'number'); assert.equal(typeof m.counters.posts_sent, 'number');
  assert.ok(m.memory.rssMb > 20 && m.memory.heapUsedMb > 0 && typeof m.memory.externalMb === 'number', 'memory gauges present');
  assert.deepEqual([m.sessions.running, m.sessions.online, m.sessions.max], [1, 0, 3]);
  assert.equal(m.limits.memSoftMb, 380); assert.equal(m.limits.memHardMb, 460);
  assert.ok(!JSON.stringify(m).includes('2348012345678'), '/metrics must not expose phone numbers');
  const promRes = await fetch(`http://127.0.0.1:${port}/metrics?format=prom`);
  assert.match(promRes.headers.get('content-type') ?? '', /text\/plain/);
  const prom = await promRes.text();
  assert.match(prom, new RegExp(`reseller_build_info\\{version="${pkg.version.replace(/\./g, '\\.')}"\\} 1`));
  assert.match(prom, /reseller_messages_received_total 0/); assert.match(prom, /reseller_sessions_max 3/);

  const jsonLines = out.split('\n').filter((l) => l.trim().startsWith('{'));
  const events = [];
  for (const l of jsonLines) { const o = JSON.parse(l); for (const k of ['ts', 'level', 'event', 'msg']) assert.ok(k in o, `missing ${k} in ${l}`); events.push(o); }
  const boot = events.find((e) => e.event === 'boot');
  assert.ok(boot, 'a JSON boot line'); assert.equal(boot.version, pkg.version); assert.equal(boot.storage, 'file'); assert.equal(boot.level, 'info');
  assert.ok(events.some((e) => e.event === 'bootstrap'), 'the bootstrap line is JSON too');
  assert.ok(!/\[boot\]|\[bootstrap\]/.test(out), 'no old-style text lines in JSON mode');

  const exited = new Promise((res) => child.on('exit', (code) => res(code)));
  child.kill('SIGTERM');
  assert.equal(await Promise.race([exited, sleep(8000).then(() => 'timeout')]), 0, 'SIGTERM must shut down cleanly');
  rmSync(cwd, { recursive: true, force: true });
  ok('/metrics (JSON) and /metrics?format=prom from a running bot: counters, memory gauges, session counts, no phone numbers; LOG_FORMAT=json makes boot/bootstrap and later lines one JSON object per line');
}

// ═══ E. profiler wiring ═══════════════════════════════════════════════════════
{
  assert.match(pkg.scripts.profile ?? '', /scripts\/profileMemory\.mjs/, 'npm run profile measures memory with real sockets');
  const src = readFileSync('scripts/profileMemory.mjs', 'utf8');
  assert.match(src, /makeWASocket/); assert.match(src, /--expose-gc/); assert.match(src, /TenantContext/);
  assert.match(readFileSync('src/doctor.ts', 'utf8'), /scripts\/profileMemory\.mjs/, 'the doctor explains where the memory estimate came from');
  ok('profiler: npm run profile uses scripts/profileMemory.mjs (real Baileys sockets, best of 0..N sessions, TenantContext per session); the doctor estimate points to it');
}

console.log(`\n${passed} stage-9 observability checks passed`);
process.exit(0);
