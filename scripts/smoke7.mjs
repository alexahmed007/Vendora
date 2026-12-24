// Deployment checks: the pre-flight doctor, fail-fast storage, /health, safe handling of a taken-over session,
// and the shape of the Docker kit. Uses child processes for anything that must behave like a real start-up.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

for (const v of ['MONGO_URL', 'POSTGRES_URL', 'MYSQL_URL', 'DB_URL']) {
  if (process.env[v]) { console.error(`Refusing to run: ${v} is set. Unset all database env vars.`); process.exit(1); }
}
process.env.DOTENV_CONFIG_PATH = '/nonexistent.env';
rmSync('./data', { recursive: true, force: true });
const ROOT = process.cwd();
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
let passed = 0; const ok = (n) => { passed++; console.log('  ✓', n); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const clean = { ...process.env };
for (const k of ['ADMIN_NUMBER', 'MONGO_URL', 'POSTGRES_URL', 'MYSQL_URL', 'DB_URL', 'NODE_ENV', 'NODE_OPTIONS', 'MAX_SESSIONS', 'TIMEZONE', 'GROQ_API_KEY', 'GEMINI_API_KEY']) delete clean[k];
clean.DOTENV_CONFIG_PATH = '/nonexistent.env';
const work = () => mkdtempSync(path.join(tmpdir(), 'rb-'));              // a scratch folder, so local files never touch the project
const doctor = (env) => spawnSync('node', [path.join(ROOT, 'dist/doctor.js')], { cwd: work(), env: { ...clean, ...env }, encoding: 'utf8', timeout: 40_000 });

// ═══ the doctor ══════════════════════════════════════════════════════════════
let r = doctor({});
assert.equal(r.status, 1); assert.match(r.stdout, /❌ ADMIN_NUMBER is not set/);
r = doctor({ ADMIN_NUMBER: '2348012345678', NODE_OPTIONS: '--max-old-space-size=350' });
assert.equal(r.status, 0, r.stdout); assert.match(r.stdout, /✅ ADMIN_NUMBER is set/); assert.match(r.stdout, /Storage is local files \(fine for testing\)/); assert.match(r.stdout, /Ready, with warnings/);
r = doctor({ ADMIN_NUMBER: '2348012345678', NODE_ENV: 'production' });
assert.equal(r.status, 1); assert.match(r.stdout, /❌ Storage is local files\. On Koyeb that disappears on every redeploy/);
r = doctor({ ADMIN_NUMBER: '123', TIMEZONE: 'Mars/Olympus' });
assert.equal(r.status, 1); assert.match(r.stdout, /doesn't look like a phone number/); assert.match(r.stdout, /not a valid time zone/);
r = doctor({ ADMIN_NUMBER: '2348012345678', MAX_SESSIONS: '10', NODE_OPTIONS: '--max-old-space-size=350' });
assert.match(r.stdout, /MAX_SESSIONS=10 needs roughly 850MB but MEM_HARD_MB is 460/);
r = doctor({ ADMIN_NUMBER: '2348012345678', GROQ_API_KEY: 'k' }); assert.match(r.stdout, /AI customer care: 1 provider configured/);
r = doctor({ ADMIN_NUMBER: '2348012345678', MONGO_URL: 'mongodb://127.0.0.1:1/x?serverSelectionTimeoutMS=800' });
assert.equal(r.status, 1); assert.match(r.stdout, /❌ The database you configured could not be used/);
ok('doctor: missing/invalid admin number, bad time zone, local files in production, an unreachable database and an oversized MAX_SESSIONS are all caught in plain words; healthy dev setup passes with warnings');

// ═══ start-up behaviour ═════════════════════════════════════════════════════
const t0 = Date.now();
r = spawnSync('node', [path.join(ROOT, 'dist/index.js')], { cwd: work(), env: { ...clean, ADMIN_NUMBER: '2348012345678', PORT: '8231', MONGO_URL: 'mongodb://127.0.0.1:1/x?serverSelectionTimeoutMS=800' }, encoding: 'utf8', timeout: 40_000 });
assert.equal(r.status, 1, `expected exit code 1, got ${r.status}`); assert.match(r.stdout + r.stderr, /\[fatal\] storage unavailable: MongoDB is configured but unreachable/);
assert.ok(!/\[bootstrap\]|\[sessions\]/.test(r.stdout), 'it must not carry on after the storage failure'); assert.ok(Date.now() - t0 < 30_000);
ok('a configured but unreachable database stops the bot with a clear [fatal] message (the host restarts it); it never falls back to local files');

{
  const cwd = work(); const port = 8232;
  const child = spawn('node', [path.join(ROOT, 'dist/index.js')], { cwd, env: { ...clean, ADMIN_NUMBER: '+234 801 234 5678', PORT: String(port), SESSION_START_STAGGER_MS: '200' } });
  let out = ''; child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (out += d));
  let health = null;
  for (let i = 0; i < 60 && !health; i++) { await sleep(250); try { health = await (await fetch(`http://127.0.0.1:${port}/health`)).json(); } catch { /* not up yet */ } }
  assert.ok(health, `no /health response; log:\n${out}`);
  assert.equal(health.ok, true); assert.equal(health.version, pkg.version); assert.equal(health.storage, 'file'); assert.ok(Number.isInteger(health.uptimeSec) && health.rssMb > 20);
  assert.ok(Array.isArray(health.sessions)); assert.ok(!JSON.stringify(health).includes('2348012345678'), '/health must not expose phone numbers');
  assert.match(out, new RegExp(`\\[boot\\] reseller-bot v${pkg.version.replace(/\./g, '\\.')} .* storage: file`)); assert.match(out, /\[bootstrap\] created the control tenant for ADMIN_NUMBER \(2348012345678\)/);
  const exited = new Promise((res) => child.on('exit', (code) => res(code))); child.kill('SIGTERM');
  assert.equal(await Promise.race([exited, sleep(8000).then(() => 'timeout')]), 0, 'SIGTERM must shut down cleanly');
  ok('start-up: /health reports version, storage, uptime and memory (no phone numbers); the admin account is created from ADMIN_NUMBER (even written "+234 801 234 5678"); SIGTERM exits cleanly');
}

// ═══ a taken-over session (rolling deploy) ═══════════════════════════════════
{
  const { SessionManager } = await import('../dist/core/sessionManager.js');
  const { TenantContext } = await import('../dist/core/tenantContext.js');
  const { createTenant, getTenant, patchTenant } = await import('../dist/store/tenants.js');
  const mk = async (id, num) => { const t = await createTenant({ id, number: num }); await patchTenant(id, { status: 'active' }); return { ...t, status: 'active' }; };
  const sock = () => ({ ev: { on() {}, off() {}, removeAllListeners() {} } });
  const closeWith = async (sm, id, code) => {
    const t = await mk(id, `23470000${String(code)}${id.length}`.slice(0, 13));
    const ctx = new TenantContext(t); const s = sock(); ctx.attach(s); ctx.markOnline();
    const rt = { ctx, retries: 0, connecting: false, stopping: false, pairRequested: false, pairAttempts: 0 }; sm.runtimes.set(id, rt);
    await sm.onConnection(rt, s, { connection: 'close', lastDisconnect: { error: { output: { statusCode: code } } } });
    return ctx;
  };
  const sm = new SessionManager(); const halted = []; sm.on('halted', (ctx, why) => halted.push([ctx.id, why]));
  await closeWith(sm, 'swap', 440);                                              // another instance took the session over
  assert.equal((await getTenant('swap')).status, 'active', 'the stored status must stay active so they start again after a restart');
  assert.equal(sm.get('swap'), undefined); assert.match(halted[0][1], /taken over by another running instance/);
  await closeWith(sm, 'unlinked', 401);                                          // the customer removed the device on their phone
  assert.equal((await getTenant('unlinked')).status, 'needs_relink');
  ok('rolling deploy: a session taken over by the new instance stops locally but leaves the stored status "active"; a real logout still marks the customer "needs re-link"');
}

// ═══ the Docker kit ══════════════════════════════════════════════════════════
{
  const docker = readFileSync('Dockerfile', 'utf8'), ignore = readFileSync('.dockerignore', 'utf8');
  assert.match(docker, /FROM node:22-bookworm-slim AS build/); assert.match(docker, /npm ci --omit=optional/); assert.match(docker, /npm prune --omit=dev --omit=optional/);
  // native image library: sharp is pinned exactly, and the Dockerfile adds its linux-x64 platform build (npm files it under optional)
  assert.equal(pkg.dependencies.sharp, '0.35.6', 'sharp is pinned exactly (its platform packages are versioned with it)');
  const sharpPin = pkg.dependencies.sharp.replace(/\./g, '\\.');
  assert.match(docker, new RegExp(`@img/sharp-linux-x64@${sharpPin}`), 'the Docker image must add sharp’s linux-x64 build explicitly (npm ci --omit=optional skips it)');
  assert.match(docker, /@img\/sharp-libvips-linux-x64@\d+\.\d+\.\d+/, '…and the libvips library it depends on');
  assert.match(docker, /NODE_OPTIONS=--max-old-space-size=350/); assert.match(docker, /HEALTHCHECK/); assert.match(docker, /USER node/); assert.match(docker, /CMD \["node", "dist\/index\.js"\]/);
  assert.ok(!/git clone/.test(docker), 'the image must build from this repo only');
  for (const line of ['node_modules', '.env', 'data', 'dist']) assert.ok(ignore.split('\n').includes(line), `.dockerignore must exclude ${line}`);
  assert.ok(pkg.dependencies.mongoose && pkg.dependencies.pg, 'production databases must be real dependencies'); assert.ok(pkg.optionalDependencies['better-sqlite3'] && !pkg.dependencies['better-sqlite3']);
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')); assert.ok(lock.packages['node_modules/mongoose'] && lock.packages['node_modules/@whiskeysockets/baileys'] && lock.packages['node_modules/sharp']);
  assert.equal(lock.packages['node_modules/sharp'].version, pkg.dependencies.sharp, 'the lockfile resolves sharp to the very version package.json pins');
  const sharp = (await import('sharp')).default; assert.equal(sharp.versions.sharp, pkg.dependencies.sharp, 'sharp loads in this environment');
  assert.match(doctor({ ADMIN_NUMBER: '2348012345678', NODE_OPTIONS: '--max-old-space-size=350' }).stdout, /Image tools: sharp 0\.35\.6/, 'the doctor reports the image library');
  const { VERSION } = await import('../dist/version.js'); assert.equal(VERSION, pkg.version);
  assert.equal(pkg.engines.node, '>=20.19.0 <25', 'Render picks the newest Node that satisfies engines: an open-ended range gave it Node 26 (untested)');
  assert.equal(readFileSync('.node-version', 'utf8').trim(), '22', 'Render and the Dockerfile both use the Node 22 the tests run on');
  assert.equal(pkg.dependencies['@whiskeysockets/baileys'], '7.2.4', 'Baileys is pinned exactly: an open range let a deploy without the lockfile pull in different typings');
  assert.equal(lock.packages['node_modules/@whiskeysockets/baileys'].version, pkg.dependencies['@whiskeysockets/baileys'], 'the lockfile resolves Baileys to the very version package.json pins');
  ok('Docker kit: two-stage build with sharp’s native linux-x64 build added explicitly (no git), 350MB heap, health check, non-root user, secrets and data excluded; lockfile present and pinned; production databases are real dependencies');
}

console.log(`\n${passed} deployment checks passed`);
process.exit(0);
