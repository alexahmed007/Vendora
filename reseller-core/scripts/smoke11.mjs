// Stage 7, part 2: admin alerts (throttled, with recovery), reconnect events, platform activity stats,
// the notice to all customers, and the new admin screens. Fake sockets and a fake clock only.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';

for (const v of ['MONGO_URL', 'POSTGRES_URL', 'MYSQL_URL', 'DB_URL']) {
  if (process.env[v]) { console.error(`Refusing to run: ${v} is set. Unset all database env vars.`); process.exit(1); }
}
process.env.DOTENV_CONFIG_PATH = '/nonexistent.env';
rmSync('./data', { recursive: true, force: true });
Object.assign(process.env, { ADMIN_NUMBER: '2348012345678', COMMAND_COOLDOWN_MS: '1', TIMEZONE: 'Africa/Lagos', PLATFORM_NAME: 'Resella' });

const { config } = await import('../dist/config.js');
const { AdminAlerts } = await import('../dist/core/alerts.js');
const { SessionManager } = await import('../dist/core/sessionManager.js');
const stats = await import('../dist/core/platformStats.js');
const ab = await import('../dist/core/adminBroadcast.js');
const { createTenant, getTenant, patchTenant, listTenants } = await import('../dist/store/tenants.js');
const { PluginHost } = await import('../dist/core/pluginHost.js');
const { TenantContext } = await import('../dist/core/tenantContext.js');
const { countSent } = await import('../dist/core/queue.js');
const { addLead } = await import('../dist/core/leads.js');
const { localParts } = await import('../dist/lib/postingPolicy.js');
const bs = await import('../dist/ui/menuSession.js');
const corePlugin = (await import('../dist/plugins/core.js')).default;
const adminPlugin = (await import('../dist/plugins/admin.js')).default;

setInterval(() => {}, 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 2500) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (cond()) return true; await sleep(10); } return false; }
const must = async (cond, ms) => { if (!(await waitFor(cond, ms))) throw new Error(`timed out waiting for: ${cond.toString().slice(0, 150)}\n  last message the admin saw: ${globalThis.__asock ? JSON.stringify(lastText(globalThis.__asock).slice(0, 400)) : '-'}`); };
let passed = 0; const ok = (n) => { passed++; console.log('  ✓', n); };
const DAY = 86_400_000, HOUR = 3_600_000;

function fakeSock(userId) {
  const em = new EventEmitter();
  const sock = { ev: { on: (e, f) => em.on(e, f), off: (e, f) => em.off(e, f), emit: (e, p) => em.emit(e, p), removeAllListeners: () => em.removeAllListeners() }, user: { id: userId }, sent: [],
    async sendMessage(jid, content, opts) { const key = { id: `OUT${sock.sent.length + 1}`, remoteJid: jid, fromMe: true }; sock.sent.push({ jid, content, opts, key }); return { key, message: content }; } };
  return sock;
}
let seq = 0;
const msg = ({ chat, text, fromMe = false }) => ({ key: { id: `M${++seq}`, remoteJid: chat, fromMe }, message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'Admin' });
const up = (sock, messages) => sock.ev.emit('messages.upsert', { messages, type: 'notify' });
const online = (tenant, sock) => { const c = new TenantContext(tenant); c.attach(sock); c.markOnline(); return c; };
const lastText = (s) => s.sent.at(-1)?.content?.text ?? '';
const recent = (s, re, n = 4) => s.sent.slice(-n).some((m) => re.test(m.content?.text ?? ''));   // a bad answer gets a hint and then the question again
const mkSessions = (list = []) => ({ start: async () => ({}), stop: async () => {}, halt: async () => {}, get: () => undefined, list: () => list });
let n = 0;
const mk = async (over = {}) => { const id = `d${++n}`; await createTenant({ id, number: `234710${String(n).padStart(7, '0')}`, label: over.label }); const { label, ...rest } = over; await patchTenant(id, { status: 'active', plan: 'monthly', ...rest }); return id; };
const pauseAll = async () => { for (const t of await listTenants()) await patchTenant(t.id, { status: 'paused' }); };

// ═══ A. admin alerts ═════════════════════════════════════════════════════════
{
  let now = 1_000_000; const out = []; let up_ = true;
  const alerts = new AdminAlerts(async (t) => { if (!up_) return false; out.push(t); return true; }, HOUR, () => now);
  assert.equal(await alerts.raise('memory', 'high'), true);
  assert.equal(await alerts.raise('memory', 'high again'), false, 'same problem within the hour: not repeated');
  assert.equal(await alerts.raise('reconnect:a', 'a is down'), true, 'a different key is independent');
  now += HOUR + 1; assert.equal(await alerts.raise('memory', 'still high'), true, 'after the cooldown it may repeat');
  up_ = false; assert.equal(await alerts.raise('ratelimit:x', 'limited'), false, 'the admin could not be reached…');
  up_ = true; assert.equal(await alerts.raise('ratelimit:x', 'limited'), true, '…so it was not counted as sent: the next occurrence delivers it');
  assert.equal(await alerts.recovered('memory', 'memory ok'), true); assert.equal(await alerts.recovered('memory', 'memory ok'), false, 'only once');
  assert.equal(await alerts.recovered('never-raised', 'x'), false, 'no "all clear" for something the admin never heard about');
  assert.equal(await alerts.raise('memory', 'high once more'), true, 'after recovery the same problem can alert again at once');
  assert.deepEqual(out, ['high', 'a is down', 'still high', 'limited', 'memory ok', 'high once more']);
  const broken = new AdminAlerts(async () => { throw new Error('socket closed'); }, HOUR, () => now); assert.equal(await broken.raise('k', 't'), false, 'a failing send never throws into the caller');
  ok('alerts: once per problem per hour, independent keys, undelivered ones retry, recovery notes only for alerts that went out, a broken send never throws');
}
{ // the session manager reports every reconnect attempt
  const sm = new SessionManager(); const seen = [];
  sm.on('reconnecting', (ctx, attempt) => seen.push([ctx.id, attempt]));
  sm.schedule = () => {};                                          // don't really reconnect
  const rt = { ctx: new TenantContext({ id: 'flaky', number: '2347199999999', status: 'active', plan: 't', expiresAt: null, createdAt: 0, sudo: [] }), retries: 0 };
  for (let i = 0; i < 6; i++) sm.scheduleReconnect(rt);
  assert.deepEqual(seen.map((x) => x[1]), [1, 2, 3, 4, 5, 6]); assert.ok(seen.every((x) => x[0] === 'flaky'));
  assert.ok(config.alertReconnectAttempts >= 3 && config.alertReconnectAttempts <= 10, 'a sensible default alert threshold');
  ok('the session manager announces every reconnect attempt with its count (the alert fires from the 5th in a row)');
}

// ═══ B. platform activity ════════════════════════════════════════════════════
const NOW = Date.now(); const today = localParts(NOW, config.timeZone).day; const daysAgo = (k) => localParts(NOW - k * DAY, config.timeZone).day;
{
  await pauseAll();
  const busy = await mk({ label: 'Busy Shop' }), calm = await mk({ label: 'Calm Shop' }), idle = await mk({ label: 'Idle Shop' }), off = await mk({ label: 'Stopped Shop' }), paused = await mk({ status: 'paused', label: 'Paused Shop' });
  const ctxOf = async (id) => new TenantContext(await getTenant(id));
  const b = await ctxOf(busy); for (let i = 0; i < 4; i++) await countSent(b, today); for (let i = 0; i < 3; i++) await countSent(b, daysAgo(2)); await countSent(b, daysAgo(10));
  await addLead(b, { customerId: 'c1', customerName: 'Amaka', phone: '2347000000001', chatId: 'x@s.whatsapp.net', kind: 'order', text: 'I want it', productId: null, productTitle: 'Kettle' });
  await b.store('orders').set('o1', { id: 'o1', number: 1001, status: 'pending', createdAt: NOW, lines: [{ title: 'Kettle', qty: 1, unitPrice: 1000 }], total: 1000 });
  const c = await ctxOf(calm); await countSent(c, daysAgo(3));
  const sock1 = fakeSock('1:1@s.whatsapp.net'), sock2 = fakeSock('2:1@s.whatsapp.net'), sock3 = fakeSock('3:1@s.whatsapp.net');
  const live = [online(await getTenant(busy), sock1), online(await getTenant(calm), sock2), online(await getTenant(idle), sock3)];   // 'off' is not running
  const s = await stats.gatherPlatformStats({ list: () => live }, NOW);
  assert.equal(s.customers, 4, 'active customers only: paused ones and the control tenant are left out'); assert.equal(s.running, 3);
  assert.deepEqual([s.postsToday, s.postsWeek, s.leadsWeek, s.ordersWeek], [4, 8, 1, 1], 'sums across customers; the post from 10 days ago is not in the week');
  assert.deepEqual(s.perCustomer.map((x) => x.id), [busy, calm, idle, off], 'busiest first, then by id');
  assert.deepEqual(s.quiet.map((x) => x.id), [idle], 'running with nothing at all for a week is flagged; a stopped customer is not "quiet", it is stopped');
  const text = stats.formatPlatformStats(s);
  assert.match(text, /4 live customers · 3 running now/); assert.match(text, /Today: 4 posts sent/); assert.match(text, /Busy Shop: 7 posts/); assert.match(text, /Stopped Shop: 0 posts, 0 replies, 0 orders \(not running\)/); assert.match(text, /Quiet all week: Idle Shop/);
  assert.ok(!/Kettle|Amaka|2347000000001|I want it/.test(text), 'counts only: no product, buyer or message content reaches the admin');
  ok('platform activity: per-customer and total counts for today/7 days (running or not), quiet customers flagged, nothing about buyers or messages');
}

// ═══ C. the notice to all customers ══════════════════════════════════════════
{
  await pauseAll();
  const a = await mk({ label: 'A' }), b = await mk({ label: 'B' }), pend = await mk({ status: 'pending' }), relink = await mk({ status: 'needs_relink' }), ex = await mk({ status: 'expired', expiresAt: Date.now() - DAY }), pz = await mk({ status: 'paused' });
  assert.deepEqual(ab.noticeAudience(await listTenants()).map((t) => t.id).sort(), [a, b, pend, relink].sort(), 'live, waiting-to-link and needs-re-link customers; never paused, expired or the control tenant');
  const sent = [], notes = []; const sleeps = [];
  const deps = (extra = {}) => ({ send: async (t, text) => { sent.push([t.id, text]); return 'sent'; }, notify: async (x) => { notes.push(x); return true; }, sleep: async (ms) => { sleeps.push(ms); }, gapMs: 25_000, ...extra });
  const r = await ab.startNotice(mkSessions(), 'Tonight 11pm the system restarts for 5 minutes.', deps());
  assert.equal(r.state, 'started'); assert.equal(r.count, 4);
  const busy = await ab.startNotice(mkSessions(), 'second', deps()); assert.equal(busy.state, 'busy', 'one notice at a time');
  const res = await r.done;
  assert.deepEqual(res.sent.sort(), [a, b, pend, relink].sort()); assert.equal(sent.length, 4); assert.ok(sent.every((x) => x[1] === 'Tonight 11pm the system restarts for 5 minutes.'));
  assert.deepEqual(sleeps, [25_000, 25_000, 25_000], 'spaced apart, none before the first');
  assert.match(notes.at(-1), /Notice sent to 4 of 4 customers/);
  // after it finishes, the next can start; a failing number and an offline control session are reported
  sent.length = 0; notes.length = 0;
  const r2 = await ab.startNotice(mkSessions(), 'again', deps({ send: async (t) => (t.id === b ? 'failed' : 'sent') })); const x2 = await r2.done;
  assert.deepEqual(x2.failed, [b]); assert.match(notes.at(-1), new RegExp(`Notice sent to 3 of 4 customers[\\s\\S]*Not delivered \\(check the number\\): ${b}`));
  notes.length = 0; let k = 0; const r3 = await ab.startNotice(mkSessions(), 'third', deps({ send: async () => (++k <= 2 ? 'sent' : 'offline') })); const x3 = await r3.done;
  assert.equal(x3.sent.length, 2); assert.equal(x3.notSent.length, 2); assert.match(notes.at(-1), /Notice sent to 2 of 4[\s\S]*Not sent \(your session went offline\)/);
  const r4 = await ab.startNotice(mkSessions(), 'boom', deps({ send: async () => { throw new Error('kaboom'); } })); const x4 = await r4.done; assert.equal(x4.sent.length, 0); assert.equal(x4.notSent.length, 4);
  assert.equal((await ab.startNotice(mkSessions(), 'free again', deps())).state, 'started', 'a crash inside a send never leaves the lock held');
  await sleep(50); await pauseAll(); assert.equal((await ab.startNotice(mkSessions(), 'nobody', deps())).state, 'none');
  ok('customer notice: right audience, one at a time, spaced apart, a summary to the admin; failed numbers and an offline session are reported, never silently dropped, and a crash cannot jam it');
}

// ═══ D. the admin screens ════════════════════════════════════════════════════
{
  await pauseAll();
  const CTL = config.adminNumber; const asock = fakeSock(`${CTL}:5@s.whatsapp.net`); globalThis.__asock = asock;
  await createTenant({ id: 'ctlz', number: CTL }); await patchTenant('ctlz', { status: 'active', plan: 'admin' });
  const actl = online({ id: 'ctlz', number: CTL, status: 'active', plan: 'admin', expiresAt: null, createdAt: 0, sudo: [] }, asock);
  const ah = new PluginHost({ sessions: { ...mkSessions([actl]), get: (id) => (id === 'ctlz' ? actl : undefined) } });
  [corePlugin, adminPlugin].forEach((p) => ah.register(p)); ah.onSocket(actl, asock); bs.registerPromptListener(asock);
  const chat = `${CTL}@s.whatsapp.net`; const say = (t) => up(asock, [msg({ chat, fromMe: true, text: t })]);
  const one = await mk({ label: 'Zara Gadgets' }), two = await mk({ label: 'Yemi Fabrics' });
  const z = new TenantContext(await getTenant(one)); await countSent(z, today); await countSent(z, today);
  await sleep(600); say('.admin stats'); await must(() => /Activity/.test(lastText(asock)) && /Zara Gadgets: 2 posts/.test(lastText(asock)));
  assert.match(lastText(asock), /2 live customers/);
  await sleep(600); say('.admin'); await must(() => /Admin/.test(lastText(asock)) && /Message customers/.test(lastText(asock)));
  const homeText = lastText(asock);
  const no = (label) => new RegExp(`(\\d)️⃣\\s+\\*${label}`).exec(homeText)?.[1];
  assert.deepEqual([no('👥 Customers'), no('➕ Add customer'), no('📊 System'), no('💰 Billing'), no('📈 Activity'), no('📣 Message customers'), no('🔄 Refresh')], ['1', '2', '3', '4', '5', '6', '7'], 'new options sit between System and Refresh: the old numbers do not move');
  say('5'); await must(() => /Zara Gadgets: 2 posts/.test(lastText(asock)) && /Yemi Fabrics/.test(lastText(asock)));
  await sleep(600); say('.admin'); await must(() => /Message customers/.test(lastText(asock)));
  // the notice flow: text → confirmation → background send. Intercept at the socket (control session is the fake socket).
  asock.sent.length = 0;
  say('6'); await must(() => /Write the notice for 2 customers/.test(lastText(asock)) && /Zara Gadgets, Yemi Fabrics/.test(lastText(asock)));
  say('ok'); await must(() => recent(asock, /Send between 3 and 600 characters/));
  say('Maintenance tonight at 11pm, back by 11:10.'); await must(() => /Reply \*yes\* to send/.test(lastText(asock)));
  say('maybe'); await must(() => recent(asock, /Reply yes to send, or \*cancel\* to stop/));
  say('cancel'); await must(() => /Nothing was sent/.test(lastText(asock)));
  assert.equal(asock.sent.filter((x) => /Maintenance tonight/.test(x.content?.text ?? '') && !x.jid.startsWith(CTL)).length, 0, 'cancelling sends nothing');
  // …and the yes path: really sent from the control tenant to each live customer, then a summary in the admin's own chat
  config.reminderGapMinSec = 0; config.reminderGapMaxSec = 0;
  const numbers = [(await getTenant(one)).number, (await getTenant(two)).number]; asock.sent.length = 0;
  await sleep(600); say('.admin'); await must(() => /Message customers/.test(lastText(asock)));
  say('6'); await must(() => /Write the notice for 2 customers/.test(lastText(asock)));
  say('Maintenance tonight at 11pm, back by 11:10.'); await must(() => /Reply \*yes\* to send/.test(lastText(asock))); say('YES');
  await must(() => recent(asock, /Sending to 2 customers in the background/, 6));
  await must(() => asock.sent.some((x) => x.jid === chat && /Notice sent to 2 of 2 customers/.test(x.content?.text ?? '')));
  for (const num of numbers) assert.equal(asock.sent.filter((x) => x.jid === `${num}@s.whatsapp.net` && x.content.text === 'Maintenance tonight at 11pm, back by 11:10.').length, 1, 'each customer gets it exactly once');
  assert.ok(!asock.sent.some((x) => x.jid === `${CTL}@s.whatsapp.net` && x.content.text === 'Maintenance tonight at 11pm, back by 11:10.'), 'the admin is not sent their own notice');
  ok('admin screens: .admin stats and the Activity screen show counts; Message customers asks for the text, then a yes, and cancelling sends nothing, yes sends each customer one copy and the admin a summary; existing menu numbers unchanged');
}

console.log(`\n${passed} stage-7 (part 2) checks passed`); process.exit(0);
