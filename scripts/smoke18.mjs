// Stage 9 part 2: external metrics (Prometheus extras, optional METRICS_TOKEN) and the web dashboard
// (one-time WhatsApp login code, owner view, admin view, read-only API). Fake sockets and local JSON files;
// one child process checks the HTTP endpoints of a running bot.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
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
delete process.env.METRICS_TOKEN; delete process.env.WEB_DASHBOARD; delete process.env.PUBLIC_URL;

const ROOT = process.cwd();
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const { config } = await import('../dist/config.js');
const metrics = await import('../dist/core/metrics.js');
const webAuth = await import('../dist/core/webAuth.js');
const { createWeb } = await import('../dist/web/api.js');
const { PluginHost } = await import('../dist/core/pluginHost.js');
const { TenantContext } = await import('../dist/core/tenantContext.js');
const webPlugin = (await import('../dist/plugins/web.js')).default;
const { newProductId, saveProduct } = await import('../dist/core/catalog.js');
const { placeOrder } = await import('../dist/core/orders.js');
const { updateSettings } = await import('../dist/core/settings.js');
const { createTenant, patchTenant } = await import('../dist/store/tenants.js');

setInterval(() => {}, 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0; const ok = (n) => { passed++; console.log('  ✓', n); };

function fakeSock(userId) {
  const em = new EventEmitter();
  const sock = { ev: { on: (e, f) => em.on(e, f), off: (e, f) => em.off(e, f), emit: (e, p) => em.emit(e, p), removeAllListeners: () => em.removeAllListeners() }, user: { id: userId }, sent: [],
    async sendMessage(jid, content, opts) { const key = { id: `OUT${sock.sent.length + 1}`, remoteJid: jid, fromMe: true }; sock.sent.push({ jid, content, opts, key }); return { key, message: content }; } };
  return sock;
}
let seq = 0;
const msg = ({ chat, text, fromMe = false }) => ({ key: { id: `M${++seq}`, remoteJid: chat, fromMe }, message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'R' });
function tenant(sock, id, number = '2348022222222') {
  const ctx = new TenantContext({ id, number, status: 'active', plan: 't', expiresAt: null, createdAt: 0, sudo: [] });
  ctx.attach(sock); ctx.markOnline(); return ctx;
}

// ═══ A. login codes and session tokens ═════════════════════════════════════════
{
  await webAuth.resetWebAuth();
  const t0 = 1_800_000_000_000;
  const { code, expiresAt } = await webAuth.createLoginCode('shop1', false, t0);
  assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/, '8 characters, no 0/O/1/I, XXXX-XXXX');
  assert.equal(expiresAt, t0 + webAuth.CODE_TTL_MS);
  // codes are stored hashed: the raw code must not appear in the file store
  assert.ok(!readFileSync('data/core_web_codes.json', 'utf8').includes(code.replace('-', '')), 'the raw code is not stored');

  // a fresh code replaces the previous one for the same tenant
  const second = await webAuth.createLoginCode('shop1', false, t0);
  assert.equal(await webAuth.loginWithCode(code, t0 + 1000), null, 'the older code stops working');
  assert.equal(await webAuth.loginWithCode('AAAA-AAAA', t0 + 1000), null, 'a wrong code is refused');
  assert.equal(await webAuth.loginWithCode('', t0 + 1000), null, 'an empty code is refused');

  // typing it in any case, with or without the dash, works once
  const login = await webAuth.loginWithCode(second.code.toLowerCase().replace('-', ' '), t0 + 1000);
  assert.ok(login && /^[0-9a-f]{64}$/.test(login.token), 'a 64-hex session token');
  assert.deepEqual([login.tenant, login.admin, login.expiresAt], ['shop1', false, t0 + 1000 + webAuth.SESSION_TTL_MS]);
  assert.equal(await webAuth.loginWithCode(second.code, t0 + 2000), null, 'a code works only once');
  assert.ok(!readFileSync('data/core_web_sessions.json', 'utf8').includes(login.token), 'the raw token is not stored');

  // token checks, expiry, admin flag
  assert.deepEqual(await webAuth.verifyToken(login.token, t0 + 5000), { tenant: 'shop1', admin: false });
  assert.equal(await webAuth.verifyToken('deadbeef', t0 + 5000), null, 'malformed token refused');
  assert.equal(await webAuth.verifyToken(login.token, login.expiresAt + 1), null, 'expired token refused');
  assert.equal(await webAuth.verifyToken(login.token, t0 + 5000), null, 'an expired-then-deleted token stays refused');
  const adminCode = await webAuth.createLoginCode('ctl', true, t0);
  assert.equal(await webAuth.loginWithCode(adminCode.code, t0 + webAuth.CODE_TTL_MS + 1), null, 'an expired code is refused');
  const third = await webAuth.createLoginCode('ctl', true, t0);
  const admin = await webAuth.loginWithCode(third.code, t0 + 1000);
  assert.equal(admin.admin, true);

  // deleting a customer removes their code and sessions
  const g = await webAuth.loginWithCode((await webAuth.createLoginCode('gone', false, t0)).code, t0 + 1);
  await webAuth.createLoginCode('gone', false, t0); // a fresh, unused code alongside the session
  assert.equal(await webAuth.clearWebAuth('gone'), 2, 'the code and the session are both removed');
  assert.equal(await webAuth.verifyToken(g.token, t0 + 2), null, 'their sessions are gone');
  assert.deepEqual(await webAuth.verifyToken(admin.token, t0 + 2), { tenant: 'ctl', admin: true }, 'other customers keep theirs');
  ok('web login: one-time XXXX-XXXX code valid 10 minutes (stored hashed, newer code cancels the older), works once in any case, session token valid 12 hours (stored hashed), admin flag kept, deleting a customer removes their code and sessions');
}

// ═══ B. .web command, the page and the owner/admin API ════════════════════════
{
  await webAuth.resetWebAuth();
  const RES = config.adminNumber; const ME = `${RES}`;
  await createTenant({ id: 'ctl', number: RES, label: 'Platform' });
  await createTenant({ id: 'shopjs', number: '2348022222222', label: 'JS Shop' });
  await patchTenant('shopjs', { status: 'active' });
  // owner shop with one item and one order
  const shopSock = fakeSock('2348022222222:3@s.whatsapp.net');
  const shop = tenant(shopSock, 'shopjs', '2348022222222');
  await updateSettings(shop, { markupPercent: 0, roundingStep: 100, currencySymbol: '₦', brandName: 'JS Shop' });
  const p = { id: newProductId(), vendorChatId: 'v@g.us', vendorName: 'V', sender: '1', createdAt: Date.now(), updatedAt: Date.now(), status: 'new',
    media: [], hashes: [], rawCaption: 'Electric Kettle ₦10,000\n1.8L stainless', parsed: [], cost: 10000, manualPrice: null, needsReview: false, reposts: 0, priceHistory: [], sourceMessageIds: [], stock: null };
  await saveProduct(shop, p);
  const placed = await placeOrder(shop, { customerId: 'c1', customerName: 'Ada Buyer', phone: '2348099999999', chatId: '2348099999999@s.whatsapp.net', lines: [{ productId: p.id, title: 'Electric Kettle', qty: 2, unitPrice: 12000 }], deliveryFee: 0, address: '12 Main St', source: 'manual' });
  assert.equal(placed.ok, true);
  // control tenant (the platform admin)
  const ctlSock = fakeSock(`${RES}:5@s.whatsapp.net`);
  const ctl = tenant(ctlSock, 'ctl', RES);
  const sessions = { start: async () => ({}), stop: async () => {}, halt: async () => {}, get: () => undefined, list: () => [ctl, shop] };
  const host = new PluginHost({ sessions });
  host.register(webPlugin);
  host.onSocket(ctl, ctlSock);
  host.onSocket(shop, shopSock);

  // `.web` for the owner: a code in the owner's own chat, with the dashboard path
  config.publicUrl = 'https://bot.example.test';
  shopSock.ev.emit('messages.upsert', { messages: [msg({ chat: '2348022222222@s.whatsapp.net', fromMe: true, text: '.web' })], type: 'notify' });
  await sleep(250);
  const reply = shopSock.sent.at(-1)?.content?.text ?? '';
  const ownerCode = /Enter this code: \*([A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4})\*/.exec(reply)?.[1];
  assert.ok(ownerCode, `the .web reply carries a code; got: ${reply}`);
  assert.match(reply, /https:\/\/bot\.example\.test\/dashboard/);
  assert.ok(!/admin/.test(reply), 'an owner is not told about admin views');
  config.publicUrl = '';

  // `.web` for the admin: marked admin
  ctlSock.ev.emit('messages.upsert', { messages: [msg({ chat: `${ME}@s.whatsapp.net`, fromMe: true, text: '.web' })], type: 'notify' });
  await sleep(250);
  const adminReply = ctlSock.sent.at(-1)?.content?.text ?? '';
  const adminCode = /Enter this code: \*([A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4})\*/.exec(adminReply)?.[1];
  assert.ok(adminCode, 'the admin gets a code too');
  assert.match(adminReply, /Web dashboard\* \(admin\)/);

  // the HTTP handler in-process
  const handle = createWeb({ sessions });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (await handle(req, res, url)) return;
    res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (pth, opts = {}) => {
    const res = await fetch(base + pth, opts);
    let body = null; try { body = await res.json(); } catch { /* html */ }
    return { status: res.status, body, headers: res.headers, text: null };
  };
  const auth = (t) => ({ authorization: `Bearer ${t}` });
  const post = (pth, obj, headers = {}) => call(pth, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(obj) });

  // the page
  const page = await fetch(`${base}/dashboard`);
  assert.equal(page.status, 200);
  const pageText = await page.text();
  assert.match(page.headers.get('content-type') ?? '', /text\/html/);
  assert.match(pageText, /Dashboard login/);
  assert.match(page.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  assert.ok(!/<script[^>]+src=/.test(pageText) && !/<link[^>]+href=/.test(pageText), 'no outside scripts or stylesheets');
  assert.match(pageText, /\.web/, 'the login page tells the owner to send .web');

  // login
  assert.equal((await call('/api/web/overview')).status, 401, 'no token: 401');
  assert.equal((await call('/api/web/overview', { headers: auth('a'.repeat(64)) })).status, 401, 'made-up token: 401');
  assert.equal((await post('/api/web/login', { code: 'ZZZZ-ZZZZ' })).status, 401, 'wrong code: 401');
  const login = await post('/api/web/login', { code: ownerCode });
  assert.equal(login.status, 200);
  assert.deepEqual([login.body.ok, login.body.role, login.body.tenant], [true, 'owner', 'shopjs']);
  const ownerToken = login.body.token;
  assert.equal((await post('/api/web/login', { code: ownerCode })).status, 401, 'the same code cannot be used twice');

  // owner overview: only this shop, real figures, no phone numbers
  const ov = await call('/api/web/overview', { headers: auth(ownerToken) });
  assert.equal(ov.status, 200);
  assert.equal(ov.body.role, 'owner');
  assert.deepEqual([ov.body.shop.id, ov.body.shop.currency, ov.body.brandName], ['shopjs', '₦', 'JS Shop']);
  assert.deepEqual([ov.body.today.orders.created, ov.body.today.orders.pending, ov.body.today.revenue], [1, 1, 0]);
  assert.deepEqual([ov.body.open.count, ov.body.open.value], [1, 24000]);
  assert.deepEqual([ov.body.counts.new, ov.body.counts.posted], [1, 0]);
  assert.equal(typeof ov.body.queue.enabled, 'boolean');
  assert.ok(Array.isArray(ov.body.lowStock));
  assert.ok(!JSON.stringify(ov.body).includes('2348099999999'), 'the overview has no customer phone number');

  // owner items and orders
  const items = await call('/api/web/items', { headers: auth(ownerToken) });
  assert.equal(items.body.items.length, 1);
  const it = items.body.items[0];
  assert.deepEqual([it.title, it.price, it.status, it.stock, it.vendor], ['Electric Kettle', 10000, 'new', null, 'V']);
  assert.ok(!JSON.stringify(items.body).includes('10,000'), 'no raw caption with the vendor price');
  const orders = await call('/api/web/orders', { headers: auth(ownerToken) });
  assert.equal(orders.body.orders.length, 1);
  const o = orders.body.orders[0];
  assert.deepEqual([o.number, o.customerName, o.total, o.status, o.lines[0].title, o.lines[0].qty], [placed.order.number, 'Ada Buyer', 24000, 'pending', 'Electric Kettle', 2]);
  assert.ok(!('phone' in o) && !JSON.stringify(orders.body).includes('2348099999999'), 'orders carry no phone number');
  assert.equal((await call('/api/web/orders?status=open', { headers: auth(ownerToken) })).body.orders.length, 1);
  assert.equal((await call('/api/web/items?status=posted', { headers: auth(ownerToken) })).body.items.length, 0);

  // owners cannot reach admin routes
  assert.equal((await call('/api/web/admin/tenants', { headers: auth(ownerToken) })).status, 403);
  assert.equal((await call('/api/web/admin/problems', { headers: auth(ownerToken) })).status, 403);

  // admin login and admin routes
  const adminLogin = await post('/api/web/login', { code: adminCode });
  assert.deepEqual([adminLogin.status, adminLogin.body.role, adminLogin.body.tenant], [200, 'admin', 'ctl']);
  const adminToken = adminLogin.body.token;
  const tenants = await call('/api/web/admin/tenants', { headers: auth(adminToken) });
  assert.equal(tenants.status, 200);
  const row = tenants.body.tenants.find((t) => t.id === 'shopjs');
  assert.ok(row, 'the customer is listed');
  assert.deepEqual([row.status, row.running, row.online, row.control], ['active', true, true, false]);
  assert.ok(tenants.body.tenants.some((t) => t.id === 'ctl' && t.control), 'the admin account is marked');
  metrics.resetMetrics();
  metrics.noteProblem('warn', 'web.test', 'a test warning', 'shopjs');
  const probs = await call('/api/web/admin/problems', { headers: auth(adminToken) });
  assert.equal(probs.status, 200);
  assert.deepEqual([probs.body.problems.warn, probs.body.sessions.running, probs.body.sessions.online], [1, 2, 2]);
  assert.deepEqual([probs.body.recent[0].event, probs.body.recent[0].tenant], ['web.test', 'shopjs']);
  assert.equal(typeof probs.body.memory.rssMb, 'number');
  // an owner token of the control tenant must not gain admin rights by forging... the flag follows the account:
  // a token made for a normal customer with admin=false stays non-admin even if it is the control tenant.
  await webAuth.resetWebAuth();
  const ctlAsOwner = await webAuth.createLoginCode('ctl', false);
  const ctlLogin = await post('/api/web/login', { code: ctlAsOwner.code });
  assert.equal(ctlLogin.body.role, 'owner');
  assert.equal((await call('/api/web/admin/tenants', { headers: auth(ctlLogin.body.token) })).status, 403, 'admin views need a code issued while admin');

  // switched off: page and API answer 404
  config.webDashboard = false;
  assert.equal((await call('/dashboard')).status, 404);
  assert.equal((await call('/api/web/overview', { headers: auth(adminToken) })).status, 404);
  config.webDashboard = true;

  // brute force is slowed down: after 10 tries from one address, further tries get 429
  await sleep(50);
  let last = 0; let saw429 = false;
  for (let i = 0; i < 14; i++) { last = (await post('/api/web/login', { code: 'AAAA-AAAA' })).status; if (last === 429) saw429 = true; }
  assert.ok(saw429 && last === 429, 'repeated wrong codes are rate-limited');

  await new Promise((r) => server.close(r));
  ok('.web sends a one-time code in the owner\'s own chat (marked admin for the platform admin); /dashboard serves one self-contained page with a strict CSP; API needs a bearer token; owner sees only their shop (overview counts, items with selling price and no vendor price, orders without phone numbers); admin routes refuse owners and non-admin tokens and list customers and problems; WEB_DASHBOARD=off gives 404; login tries are rate-limited');
}

// ═══ C. Prometheus extras and METRICS_TOKEN on a running bot ══════════════════
{
  metrics.resetMetrics();
  metrics.noteProblem('warn', 't.warn', 'w');
  metrics.noteProblem('error', 't.err', 'e');
  const prom = metrics.metricsPrometheus({ sessions: { running: 2, online: 1, max: 3 }, memSoftMb: 380, memHardMb: 460, tenants: [{ id: 'ctl', online: true, state: 'online' }, { id: 'shop1', online: false, state: 'offline' }] });
  assert.match(prom, /# TYPE reseller_problems_total counter\nreseller_problems_total\{level="warn"\} 1\nreseller_problems_total\{level="error"\} 1/);
  assert.match(prom, /reseller_memory_limit_soft_bytes 398458880/);
  assert.match(prom, /reseller_memory_limit_hard_bytes 482344960/);
  assert.match(prom, /reseller_tenant_online\{tenant="ctl"\} 1/);
  assert.match(prom, /reseller_tenant_online\{tenant="shop1"\} 0/);

  const clean = { ...process.env };
  for (const k of ['ADMIN_NUMBER', 'MONGO_URL', 'POSTGRES_URL', 'MYSQL_URL', 'DB_URL', 'NODE_ENV', 'NODE_OPTIONS', 'MAX_SESSIONS', 'TIMEZONE', 'GROQ_API_KEY', 'GEMINI_API_KEY', 'LOG_FORMAT', 'LOG_LEVEL', 'METRICS_TOKEN', 'WEB_DASHBOARD', 'PUBLIC_URL']) delete clean[k];
  clean.DOTENV_CONFIG_PATH = '/nonexistent.env';
  const cwd = mkdtempSync(path.join(tmpdir(), 'rb-'));
  const port = 8257;
  const token = 'secret-metrics-token-123';
  const child = spawn('node', [path.join(ROOT, 'dist/index.js')], { cwd, env: { ...clean, ADMIN_NUMBER: '2348012345678', PORT: String(port), SESSION_START_STAGGER_MS: '200', METRICS_TOKEN: token } });
  let out = ''; child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (out += d));
  let health = null;
  for (let i = 0; i < 80 && !health; i++) { await sleep(250); try { health = await (await fetch(`http://127.0.0.1:${port}/health`)).json(); } catch { /* not up yet */ } }
  assert.ok(health, `no /health response; log:\n${out}`);
  assert.equal(health.ok, true, '/health stays open for the host health check');
  assert.equal((await fetch(`http://127.0.0.1:${port}/metrics`)).status, 401, 'no token: 401');
  assert.equal((await fetch(`http://127.0.0.1:${port}/metrics?token=wrong`)).status, 401, 'wrong token: 401');
  assert.equal((await fetch(`http://127.0.0.1:${port}/metrics?token=${token}`)).status, 200, '?token= works for scrapers');
  const promRes = await fetch(`http://127.0.0.1:${port}/metrics?format=prom`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(promRes.status, 200, 'Bearer works for scrapers');
  const promText = await promRes.text();
  assert.match(promText, /reseller_problems_total\{level="error"\} \d+/);
  assert.match(promText, /reseller_problems_total\{level="warn"\} \d+/);
  assert.match(promText, /reseller_tenant_online\{tenant="control"\} 0/, 'the control session is listed as offline in the fresh process');
  assert.match(promText, /reseller_memory_limit_hard_bytes \d+/);
  assert.ok(!promText.includes('2348012345678'), 'no phone numbers in Prometheus output');
  const page = await fetch(`http://127.0.0.1:${port}/dashboard`);
  assert.equal(page.status, 200, 'the dashboard page is served by the bot itself');
  const login = await fetch(`http://127.0.0.1:${port}/api/web/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'AAAA-AAAA' }) });
  assert.equal(login.status, 401, 'no code, no entry');

  const exited = new Promise((res) => child.on('exit', (code) => res(code)));
  child.kill('SIGTERM');
  assert.equal(await Promise.race([exited, sleep(8000).then(() => 'timeout')]), 0, 'SIGTERM must shut down cleanly');
  rmSync(cwd, { recursive: true, force: true });
  ok('Prometheus text gains problem totals by level, memory limit gauges and one reseller_tenant_online row per customer; with METRICS_TOKEN set /metrics needs the token (Bearer or ?token=) while /health stays open; a running bot serves /dashboard and refuses logins without a valid code');
}

console.log(`\n${passed} stage-9 dashboard checks passed`);
process.exit(0);
