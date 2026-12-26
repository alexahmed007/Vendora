// Memory profile with real Baileys sockets (Stage 9).
//
//   npm run profile                 # default: 0, 1, 2, 3, 5 sessions
//   npm run profile -- 0 1 2 3 4 6  # any session counts you like
//
// Each count is measured in a fresh Node process: it imports the same Baileys packages, opens that many
// WhatsApp sockets with the same options SessionManager uses (unlinked, so each stops at the QR step),
// builds one TenantContext per session with its caches filled to their limits, forces garbage collection
// and reports RSS, heap and external memory. Unlinked sockets use LESS memory than fully linked, busy
// sessions (which also cache Signal keys and more), so treat the numbers as a floor, not a ceiling.
// Re-run this with the user's real numbers on the production host (or read /health rssMb there).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);

if (process.argv[2] === '--child') {
  const n = Number(process.argv[3]);
  const mb = (bytes) => Math.round((bytes / 1024 / 1024) * 10) / 10;
  const { default: makeWASocket, Browsers, initAuthCreds, makeCacheableSignalKeyStore } = await import('@whiskeysockets/baileys');
  const pino = (await import('pino')).default;
  const { TenantContext } = await import('../dist/core/tenantContext.js');

  // One tenant runtime per session, caches filled to the configured ceilings (worst case for a busy tenant).
  const tenants = [];
  for (let i = 0; i < n; i++) {
    const ctx = new TenantContext({ id: `p${i}`, number: `234800000${String(i).padStart(4, '0')}`, status: 'active', plan: 'x', expiresAt: null, createdAt: 0, sudo: [] });
    for (let k = 0; k < 5_000; k++) ctx.firstSight(`m${i}-${k}`);
    for (let k = 0; k < 300; k++) ctx.cacheGroupMeta(`group-${i}-${k}@g.us`, { id: `group-${k}@g.us`, subject: `Vendor group ${k}`, participants: Array.from({ length: 40 }, (_, p) => ({ id: `234${String(p).padStart(10, '0')}@s.whatsapp.net`, admin: p === 0 ? 'admin' : null })) });
    for (let k = 0; k < 200; k++) ctx.rememberSent(`sent-${i}-${k}`, { conversation: `sent message ${k}` });
    tenants.push(ctx);
  }

  const logger = pino({ level: 'silent' });
  const sockets = [];
  const connected = [];
  for (let i = 0; i < n; i++) {
    const sock = makeWASocket({
      logger,
      browser: Browsers.macOS('Chrome'),
      auth: { creds: initAuthCreds(), keys: makeCacheableSignalKeyStore({ get: async () => ({}), set: async () => {} }, logger) },
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      generateHighQualityLinkPreview: false,
      defaultQueryTimeoutMs: 60_000,
      connectTimeoutMs: 60_000,
      keepAliveIntervalMs: 25_000,
      cachedGroupMetadata: async () => undefined,
      getMessage: async () => undefined,
    });
    sockets.push(sock);
    connected.push(new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 25_000);
      sock.ev.on('connection.update', (u) => {
        if (u.qr || u.connection === 'open') { clearTimeout(timer); resolve(true); }
      });
    }));
  }
  const got = await Promise.all(connected);
  const linked = got.filter(Boolean).length;
  await new Promise((r) => setTimeout(r, 1_500));
  for (let k = 0; k < 3; k++) { globalThis.gc?.(); await new Promise((r) => setTimeout(r, 100)); }
  const m = process.memoryUsage();
  console.log(JSON.stringify({
    sessions: n, connected: linked,
    rssMb: mb(m.rss), heapUsedMb: mb(m.heapUsed), heapTotalMb: mb(m.heapTotal), externalMb: mb(m.external), arrayBuffersMb: mb(m.arrayBuffers),
  }));
  for (const s of sockets) { try { s.end(undefined); } catch { /* already closed */ } }
  setTimeout(() => process.exit(0), 100).unref();
  process.exit(0);
}

// ── parent ────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2).filter((a) => /^\d+$/.test(a)).map(Number);
const counts = args.length ? args : [0, 1, 2, 3, 5];
const rows = [];
for (const n of counts) {
  const r = spawnSync(process.execPath, ['--expose-gc', SELF, '--child', String(n)], { encoding: 'utf8', timeout: 120_000 });
  const line = (r.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).at(-1);
  if (!line) {
    console.error(`session count ${n} failed: ${(r.stderr || r.stdout || 'no output').trim().slice(0, 400)}`);
    process.exitCode = 1;
    continue;
  }
  rows.push(JSON.parse(line));
}

console.log(`Memory profile · ${process.version} · real Baileys sockets (unlinked, at the QR step) + one fully warmed tenant runtime each\n`);
console.log('sessions  rss MB  heap used  external  total vs 0  per session');
let base = null;
for (const r of rows) {
  if (base === null) base = r;
  const delta = r.rssMb - base.rssMb;
  const per = r.sessions > 0 ? (delta / r.sessions).toFixed(1) : '-';
  console.log(
    String(r.sessions).padStart(8) + '  ' + String(r.rssMb).padStart(6) + '  ' + String(r.heapUsedMb).padStart(9) + '  ' + String(r.externalMb).padStart(8) + '  ' +
    (r.sessions === 0 ? '-' : `+${delta}`).padStart(11) + '  ' + String(per).padStart(11),
  );
  if (r.sessions > 0 && r.connected === 0) console.log(`  (warning: none of the ${r.sessions} sockets reached the QR step; check the network)`);
}
const last = rows.at(-1);
if (base && last && last.sessions > 0) {
  const per = (last.rssMb - base.rssMb) / last.sessions;
  const soft = Number(process.env.MEM_SOFT_MB || 380), hard = Number(process.env.MEM_HARD_MB || 460);
  console.log(`\nMeasured: base ${base.rssMb}MB, about ${per.toFixed(1)}MB per unlinked session.`);
  console.log(`With MEM_SOFT_MB=${soft} and MEM_HARD_MB=${hard}: about ${Math.max(0, Math.floor((soft - base.rssMb) / per))} sessions below the soft limit and ${Math.max(0, Math.floor((hard - base.rssMb) / per))} below the hard limit.`);
  console.log('These are unlinked sockets: linked, busy sessions can use more. Confirm on the real host: /health rssMb and /metrics.');
}
