// Stage 6, part 2: customer subscribe/STOP, the broadcast engine, reports and the evening summary, and every
// new dashboard screen (orders, new order, stock, reports, broadcast, settings, price bands). Fake sockets only.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';

for (const v of ['MONGO_URL', 'POSTGRES_URL', 'MYSQL_URL', 'DB_URL']) {
  if (process.env[v]) { console.error(`Refusing to run: ${v} is set. Unset all database env vars.`); process.exit(1); }
}
process.env.DOTENV_CONFIG_PATH = '/nonexistent.env';
rmSync('./data', { recursive: true, force: true });
Object.assign(process.env, { ADMIN_NUMBER: '2348012345678', COMMAND_COOLDOWN_MS: '1', TIMEZONE: 'Africa/Lagos', AI_SETTINGS_CACHE_MS: '0' });

const bc = await import('../dist/core/broadcast.js');
const rep = await import('../dist/core/reports.js');
const orders = await import('../dist/core/orders.js');
const oc = await import('../dist/core/orderChat.js');
const { saveProduct, getProduct } = await import('../dist/core/catalog.js');
const { addLead, listLeads } = await import('../dist/core/leads.js');
const { countSent } = await import('../dist/core/queue.js');
const { patchMeta } = await import('../dist/core/queue.js');
const { getSettings, updateSettings } = await import('../dist/core/settings.js');
const { addVendor } = await import('../dist/core/vendors.js');
const { addTarget } = await import('../dist/core/targets.js');
const { PluginHost } = await import('../dist/core/pluginHost.js');
const { TenantContext } = await import('../dist/core/tenantContext.js');
const aiMod = await import('../dist/core/ai.js');
const bs = await import('../dist/ui/menuSession.js');
const aic = await import('../dist/plugins/aicare.js');
const corePlugin = (await import('../dist/plugins/core.js')).default;
const menuPlugin = (await import('../dist/plugins/menu.js')).default;
const businessPlugin = (await import('../dist/plugins/business.js')).default;

setInterval(() => {}, 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 2500) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (cond()) return true; await sleep(10); } return false; }
const must = async (cond, ms) => { if (!(await waitFor(cond, ms))) throw new Error(`timed out waiting for: ${cond.toString().slice(0, 150)}`); };
let passed = 0; const ok = (n) => { passed++; console.log('  ✓', n); };

// ── fakes ───────────────────────────────────────────────────────────────────
function fakeSock(userId) {
  const em = new EventEmitter();
  const sock = { ev: { on: (e, f) => em.on(e, f), off: (e, f) => em.off(e, f), emit: (e, p) => em.emit(e, p), removeAllListeners: () => em.removeAllListeners() }, user: { id: userId }, sent: [], fail: null,
    async sendMessage(jid, content, opts) { if (sock.fail) { const e = sock.fail; throw e; } const key = { id: `OUT${sock.sent.length + 1}`, remoteJid: jid, fromMe: true }; sock.sent.push({ jid, content, opts, key }); return { key, message: content }; } };
  return sock;
}
let seq = 0;
const msg = ({ id, chat, text, from, fromMe = false, ts = Date.now(), extra, pushName = 'Amaka' }) => ({ key: { id: id ?? `M${++seq}`, remoteJid: chat, fromMe, participant: from }, message: extra ?? { conversation: text }, messageTimestamp: Math.floor(ts / 1000), pushName });
const up = (sock, messages, type = 'notify') => sock.ev.emit('messages.upsert', { messages, type });
const fakeSessions = { start: async () => ({}), stop: async () => {}, halt: async () => {}, get: () => undefined, list: () => [] };
const fakeAi = { providers: 1, async complete() { return 'Yes. 😊'; } };
aiMod.setAiClient(fakeAi);

let shopN = 0, pid = 0;
const T = Date.parse('2026-12-08T11:00:00+01:00');                 // a Tuesday, 11:00 in Lagos
const DAY = 86_400_000;
const product = (over = {}) => ({ id: `z${++pid}`, vendorChatId: 'VG@g.us', vendorName: 'Shoe Plug', sender: '1', createdAt: Date.now() - pid, updatedAt: Date.now(), status: 'posted', media: [], hashes: [`ZH${pid}`], rawCaption: 'Kenwood electric kettle 8,000', parsed: [], cost: 8000, manualPrice: null, needsReview: false, reposts: 0, priceHistory: [], sourceMessageIds: [`zm${pid}`], ...over });
async function shop(opts = {}, createdAt = 0) {
  const n = ++shopN; const number = `23480600${String(n).padStart(5, '0')}`;
  const sock = fakeSock(`${number}:1@s.whatsapp.net`);
  const ctx = new TenantContext({ id: `biz${n}`, number, status: 'active', plan: 't', expiresAt: null, createdAt, sudo: [] }); ctx.attach(sock); ctx.markOnline();
  const host = new PluginHost({ sessions: fakeSessions });
  [corePlugin, menuPlugin, { ...businessPlugin, schedules: [] }, { ...aic.default, schedules: [] }].forEach((p) => host.register(p));
  host.onSocket(ctx, sock); bs.registerPromptListener(sock);
  await updateSettings(ctx, { markupPercent: 20, roundingStep: 100, brandName: 'Acme Home', contactLine: 'Order: 0901 111 2222', hoursStart: 0, hoursEnd: 0, aiMode: 'off', deliveryFee: 2000, paymentInfo: 'GTBank 0123456789 Acme Home', ...opts });
  const own = `${number}@s.whatsapp.net`;
  const cust = (k) => `23470700${String(k).padStart(5, '0')}@s.whatsapp.net`;
  const dm = (k, text) => up(sock, [msg({ chat: cust(k), from: undefined, text })]);
  const say = (t, chat = own) => up(sock, [msg({ chat, fromMe: true, text: t })]);
  return { n, number, sock, ctx, own, cust, dm, say, host };
}
const toOwner = (S) => S.sock.sent.filter((x) => x.jid === S.own).map((x) => x.content.text);
const toCust = (S, k) => S.sock.sent.filter((x) => x.jid === S.cust(k)).map((x) => x.content.text);
const last = (S) => S.sock.sent.at(-1)?.content?.text ?? '';

// ═══ A. customers: subscribe / STOP (business plugin) ═══════════════════════
{
  const S = await shop();
  S.dm(1, 'subscribe'); await sleep(80); assert.equal(S.sock.sent.length, 0, 'broadcasts are off: "subscribe" is ignored'); assert.equal((await bc.listSubscribers(S.ctx)).length, 0);
  await updateSettings(S.ctx, { broadcastEnabled: true });
  S.dm(1, 'subscribe'); await must(() => toCust(S, 1).some((t) => /You’re on the list/.test(t)));
  assert.deepEqual((await bc.listSubscribers(S.ctx)).map((x) => [x.jid, x.name]), [[S.cust(1), 'Amaka']]);
  S.dm(1, 'please add me to the list'); await must(() => toCust(S, 1).some((t) => /already on the list/.test(t))); assert.equal((await bc.listSubscribers(S.ctx)).length, 1);
  S.dm(1, 'STOP'); await must(() => toCust(S, 1).some((t) => /unsubscribed/.test(t))); assert.equal((await bc.listSubscribers(S.ctx)).length, 0);
  const n = S.sock.sent.length; S.dm(2, 'stop'); await sleep(80); assert.equal(S.sock.sent.length, n, '"stop" from someone who never subscribed is not ours: no reply');
  await bc.addSubscriber(S.ctx, S.cust(3), 'Ben', null); await updateSettings(S.ctx, { broadcastEnabled: false });
  S.dm(3, 'Stop.'); await must(() => toCust(S, 3).some((t) => /unsubscribed/.test(t))); assert.equal((await bc.listSubscribers(S.ctx)).length, 0, 'opting out works even when broadcasts are switched off');
  const before = S.sock.sent.length; S.dm(4, 'how do I unsubscribe'); await sleep(80); assert.equal(S.sock.sent.length, before, '"unsubscribe" inside a sentence is not a subscribe request');
  ok('customers: "subscribe" joins only when broadcasts are on (and only once), "STOP" always leaves, a stranger’s "stop" is ignored');
}
{ // a subscriber who types "stop" in the middle of an order
  const S = await shop({ aiMode: 'always', aiTakeOrders: true, hoursStart: 0, hoursEnd: 0, shopInfo: 'Pay by transfer.', broadcastEnabled: true });
  const k = product({ stock: 5 }); await saveProduct(S.ctx, k); await addVendor(S.ctx, 'VG@g.us', 'Shoe Plug'); await bc.addSubscriber(S.ctx, S.cust(5), 'Amaka', null);
  const run = () => aic.sweep(S.ctx, { ai: fakeAi, now: Date.now() + 5_000, sleep: async () => {} });
  S.dm(5, 'I want to buy the kenwood kettle'); await sleep(60); await run();
  const drafting = () => oc.hasActiveOrder(S.ctx, S.cust(5), S.cust(5).split('@')[0]);
  assert.equal(drafting(), true, 'control: the order is under way');
  S.dm(5, 'stop'); await must(() => toCust(S, 5).some((t) => /unsubscribed/.test(t)));
  assert.equal(drafting(), false, 'saying stop also drops the half-finished order (no zombie draft that later asks for an address)');
  ok('a subscriber who types "stop" mid-order is unsubscribed AND the unfinished order is dropped');
}

// ═══ B. the broadcast engine ════════════════════════════════════════════════
const fixed = { rand: () => 0 };                                   // the gap is then always the minimum (30 s)
const fakeNotes = () => { const notes = []; return { notes, notify: async (_c, key, text) => { notes.push([key, text]); } }; };
{ // policy: paused / quiet / gap / skipped / completion notice
  const S = await shop({ broadcastEnabled: true }); const { notes, notify } = fakeNotes(); const deps = (now) => ({ now: () => now, notify, ...fixed });
  for (const [k, nm] of [[1, 'A'], [2, 'B'], [3, 'C']]) await bc.addSubscriber(S.ctx, S.cust(k), nm, null, T);
  const made = await bc.createBroadcast(S.ctx, 'New kettles in stock', T); assert.equal(made.queued, 3);
  assert.deepEqual(await bc.broadcastTick(S.ctx, deps(T)), { kind: 'sent', jobId: `${made.id}-0` }.kind ? { kind: 'sent', jobId: `${made.id}-0` } : null);
  assert.equal(toCust(S, 3).length + toCust(S, 2).length + toCust(S, 1).length, 1);
  const text = S.sock.sent.at(-1).content.text; assert.equal(text, `New kettles in stock${bc.UNSUBSCRIBE_LINE}`); assert.match(text, /Reply \*STOP\* to unsubscribe/);
  assert.deepEqual(await bc.broadcastTick(S.ctx, deps(T + 1_000)), { kind: 'blocked', reason: 'gap' });
  await updateSettings(S.ctx, { broadcastEnabled: false }); assert.deepEqual(await bc.broadcastTick(S.ctx, deps(T + 60_000)), { kind: 'blocked', reason: 'paused' });
  await updateSettings(S.ctx, { broadcastEnabled: true, postingEnabled: false }); assert.deepEqual(await bc.broadcastTick(S.ctx, deps(T + 60_000)), { kind: 'blocked', reason: 'paused' }, 'the posting kill switch also stops broadcasts');
  await updateSettings(S.ctx, { postingEnabled: true });
  const night = Date.parse('2026-12-08T23:30:00+01:00'); assert.deepEqual(await bc.broadcastTick(S.ctx, deps(night)), { kind: 'blocked', reason: 'quiet' });
  await patchMeta(S.ctx, { pausedUntil: T + 3_600_000 }); assert.deepEqual(await bc.broadcastTick(S.ctx, deps(T + 60_000)), { kind: 'blocked', reason: 'cooldown' }); await patchMeta(S.ctx, { pausedUntil: 0 });
  assert.equal((await bc.broadcastTick(S.ctx, deps(T + 31_000))).kind, 'sent');
  await bc.removeSubscriber(S.ctx, S.cust(3)); const third = await bc.broadcastTick(S.ctx, deps(T + 62_000)); assert.equal(third.kind, 'skipped', 'a subscriber who left meanwhile is skipped, never messaged');
  assert.equal(toCust(S, 3).length, 0);
  assert.equal(notes.filter(([k]) => k === `bcast-done:${made.id}`).length, 1, 'the owner gets exactly one "broadcast finished" notice, even when the LAST job was a skipped one');
  assert.match(notes.find(([k]) => k.startsWith('bcast-done'))[1], /2 sent, 1 not delivered/);
  assert.deepEqual(await bc.broadcastTick(S.ctx, deps(T + 120_000)), { kind: 'idle' });
  ok('broadcast engine: one message at a time, unsubscribe line added, 30 s gap, off/kill-switch/quiet hours/rate-limit pause block it, an unsubscribed customer is skipped, one completion notice');
}
{ // daily cap, warm-up
  const S = await shop({ broadcastEnabled: true, broadcastDailyCap: 2 }); const { notify } = fakeNotes(); const deps = (now) => ({ now: () => now, notify, ...fixed });
  for (let k = 1; k <= 3; k++) await bc.addSubscriber(S.ctx, S.cust(k), `N${k}`, null, T); await bc.createBroadcast(S.ctx, 'Hi', T);
  assert.equal((await bc.broadcastTick(S.ctx, deps(T))).kind, 'sent'); assert.equal((await bc.broadcastTick(S.ctx, deps(T + 31_000))).kind, 'sent');
  assert.deepEqual(await bc.broadcastTick(S.ctx, deps(T + 62_000)), { kind: 'blocked', reason: 'cap' });
  assert.equal((await bc.broadcastTick(S.ctx, deps(T + DAY))).kind, 'sent', 'the cap resets the next local day');
  const W = await shop({ broadcastEnabled: true, broadcastDailyCap: 50 }, T);             // an account created today
  for (let k = 1; k <= 12; k++) await bc.addSubscriber(W.ctx, W.cust(k), `W${k}`, null, T); await bc.createBroadcast(W.ctx, 'Hi', T);
  let sent = 0; for (let i = 0; i < 12; i++) { const r = await bc.broadcastTick(W.ctx, { now: () => T + i * 31_000, notify, ...fixed }); if (r.kind === 'sent') sent++; }
  assert.equal(sent, 10, 'a brand-new account may send only 10 on its first day, whatever the cap');
  ok('broadcast engine: daily cap enforced and reset next day; a new account is held to the 10-a-day warm-up');
}
{ // WhatsApp errors
  const S = await shop({ broadcastEnabled: true }); const { notes, notify } = fakeNotes(); const deps = (now) => ({ now: () => now, notify, ...fixed });
  await bc.addSubscriber(S.ctx, S.cust(1), 'A', null, T); await bc.addSubscriber(S.ctx, S.cust(2), 'B', null, T); await bc.createBroadcast(S.ctx, 'Hi', T);
  S.sock.fail = new Error('rate-overlimit'); const r = await bc.broadcastTick(S.ctx, deps(T)); assert.equal(r.kind, 'retry');
  assert.equal(notes.filter(([k]) => k === 'ratelimit').length, 1); assert.deepEqual(await bc.broadcastTick(S.ctx, deps(T + 3_600_000)), { kind: 'blocked', reason: 'cooldown' }, 'paused for 2 hours');
  S.sock.fail = null; assert.equal((await bc.broadcastTick(S.ctx, deps(T + 2 * 3_600_000 + 60_000))).kind, 'sent', 'resumes after the pause');
  const P = await shop({ broadcastEnabled: true }); await bc.addSubscriber(P.ctx, P.cust(1), 'A', null, T); await bc.createBroadcast(P.ctx, 'Hi', T);
  P.sock.fail = new Error('not-authorized'); assert.equal((await bc.broadcastTick(P.ctx, { now: () => T, notify, ...fixed })).kind, 'failed');
  assert.deepEqual(await bc.broadcastProgress(P.ctx), { pending: 0, sent: 0, failed: 1 });
  const Q = await shop({ broadcastEnabled: true }); await bc.addSubscriber(Q.ctx, Q.cust(1), 'A', null, T); await bc.createBroadcast(Q.ctx, 'Hi', T);
  Q.sock.fail = new Error('socket hiccup'); assert.equal((await bc.broadcastTick(Q.ctx, { now: () => T, notify, ...fixed })).kind, 'retry'); Q.sock.fail = null;
  assert.equal((await bc.broadcastTick(Q.ctx, { now: () => T + 2 * 60_000, notify, ...fixed })).kind, 'idle', 'a transient failure waits 5 minutes before the retry');
  assert.equal((await bc.broadcastTick(Q.ctx, { now: () => T + 6 * 60_000, notify, ...fixed })).kind, 'sent');
  ok('broadcast engine: rate limit pauses 2 h with an owner notice and then resumes; a permanent error fails the job; a transient error is retried after 5 minutes');
}

// ═══ C. reports and the evening summary ═════════════════════════════════════
const DAYKEY = '2026-12-08';
async function seededShop() {
  const S = await shop({ summaryEnabled: true, summaryHour: 20 });
  const ctx = S.ctx;
  for (let i = 0; i < 3; i++) await countSent(ctx, DAYKEY);                                   // 3 posts sent today
  await ctx.store('ai_stats').set(`day:${DAYKEY}`, { n: 7 });                                  // 7 assistant replies today
  const p1 = product({ createdAt: T - 3_600_000, postedAt: T - 3_600_000, stock: null }), p2 = product({ createdAt: T - 7_200_000, status: 'new' });
  const low = product({ createdAt: T - 3_600_000, postedAt: T - 3_000_000, stock: 1, rawCaption: 'Air fryer 4L 21,000' }), old = product({ createdAt: T - 3 * DAY, postedAt: T - 3 * DAY, stock: null });
  for (const p of [p1, p2, low, old]) await saveProduct(ctx, p);
  const base = { customerId: 'c1', customerName: 'Amaka', phone: '2347020000001', chatId: '2347020000001@s.whatsapp.net', address: 'Ikeja', source: 'ai', deliveryFee: 0 };
  const line = (qty) => [{ productId: p1.id, title: 'Kenwood electric kettle', qty, unitPrice: 9600 }];
  const o1 = await orders.placeOrder(ctx, { ...base, lines: line(2) }, T - 1_800_000); await orders.setOrderStatus(ctx, o1.order.id, 'paid', T - 600_000);
  await orders.placeOrder(ctx, { ...base, lines: line(1) }, T - 1_200_000);                    // pending
  const o4 = await orders.placeOrder(ctx, { ...base, lines: line(5) }, T - 2_400_000); await orders.setOrderStatus(ctx, o4.order.id, 'cancelled', T - 2_000_000);
  const o3 = await orders.placeOrder(ctx, { ...base, lines: line(1) }, T - 2 * DAY); await orders.setOrderStatus(ctx, o3.order.id, 'delivered', T - 2 * DAY + 60_000);   // two days ago, paid on delivery
  for (const [id, at] of [['c1', T - 1_000_000], ['c2', T - 900_000]]) await addLead(ctx, { customerId: id, customerName: 'C', phone: null, chatId: 'x', kind: 'question', text: 'hi', productId: null, productTitle: '' }, at);
  await addLead(ctx, { customerId: 'd', customerName: 'D', phone: null, chatId: 'y', kind: 'order', text: 'hi', productId: null, productTitle: '' }, T - 2 * DAY);
  return S;
}
{
  const S = await seededShop(); const sym = { brand: 'Acme Home', symbol: '₦' };
  const d = await rep.gatherReport(S.ctx, 'today', T);
  assert.deepEqual([d.posts, d.imported, d.posted, d.aiReplies, d.newLeads], [3, 3, 2, 7, 2]);
  assert.deepEqual(d.orders, { created: 3, pending: 1, paid: 1, delivered: 0, cancelled: 1 });
  assert.equal(d.revenue, 19_200, 'money in = orders paid today (the cancelled one is not money)');
  assert.deepEqual(d.top, [{ title: 'Kenwood electric kettle', qty: 3 }], 'cancelled orders are not best sellers');
  assert.deepEqual(d.open, { count: 2, value: 28_800 });
  assert.deepEqual(d.lowStock, [{ title: 'Air fryer 4L', stock: 1 }], 'low stock shows a clean name, not the vendor’s price');
  const txt = rep.formatReport(d, sym);
  for (const part of ['📊 *Today* · Acme Home', '3 new items from vendors · ✅ 2 posted · 📤 3 posts sent', '7 assistant replies · 🙋 2 new leads', '3 new orders (1 paid, 1 pending, 1 cancelled)', 'Money in: *₦19,200*', 'Best sellers: Kenwood electric kettle ×3', 'Open orders: 2 (₦28,800)', 'Low stock: Air fryer 4L (1)']) assert.ok(txt.includes(part), part);
  assert.ok(!txt.includes('21,000') && !txt.includes('8,000'), 'no vendor prices in the report');
  const w = await rep.gatherReport(S.ctx, 'week', T);
  assert.deepEqual([w.imported, w.posted, w.newLeads], [4, 3, 3]); assert.deepEqual(w.orders, { created: 4, pending: 1, paid: 1, delivered: 1, cancelled: 1 }); assert.equal(w.revenue, 19_200 + 9_600);
  assert.match(rep.formatReport(w, sym), /^📊 \*Last 7 days\*/);
  const empty = await shop(); const e = await rep.gatherReport(empty.ctx, 'today', T); assert.equal(rep.isQuietReport(e), true); assert.match(rep.formatReport(e, { brand: '', symbol: '₦' }), /Nothing to report yet\./);
  ok('reports: today and 7-day numbers (posts, imports, assistant replies, leads, orders by status, money in, best sellers, open value, low stock) from seeded data; cancelled orders excluded; no vendor prices');
}
{ // the evening summary
  const S = await seededShop(); const at = (h, m = 0, day = '2026-12-08') => Date.parse(`${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+01:00`);
  assert.equal(await rep.maybeSendSummary(S.ctx, at(19, 30)), false, 'before the summary hour: nothing'); assert.equal(toOwner(S).length, 0);
  assert.equal(await rep.maybeSendSummary(S.ctx, at(20, 5)), true); assert.equal(toOwner(S).length, 1); assert.match(toOwner(S)[0], /^📊 \*Today\* · Acme Home/);
  assert.equal(await rep.maybeSendSummary(S.ctx, at(21, 0)), false, 'only once per local day'); assert.equal(toOwner(S).length, 1);
  assert.equal(await rep.maybeSendSummary(S.ctx, at(22, 0, '2026-12-12')), true, 'orders still waiting keep the summary alive as a reminder'); assert.match(toOwner(S).at(-1), /Open orders: 2 \(₦28,800\)/);
  const Q = await shop({ summaryEnabled: true, summaryHour: 20 }); assert.equal(await rep.maybeSendSummary(Q.ctx, at(21, 0)), false, 'a day with nothing at all sends nothing'); assert.equal(toOwner(Q).length, 0);
  await updateSettings(S.ctx, { summaryEnabled: false }); const S2 = await seededShop(); await updateSettings(S2.ctx, { summaryEnabled: false });
  assert.equal(await rep.maybeSendSummary(S2.ctx, at(21, 0)), false); assert.equal(toOwner(S2).length, 0, 'switched off: nothing');
  const S3 = await seededShop(); S3.ctx.markOffline?.(); const online = S3.ctx.online; if (!online) assert.equal(await rep.maybeSendSummary(S3.ctx, at(21, 0)), false);
  ok('evening summary: not before the chosen hour, sent once per local day, silent on a quiet day, silent when switched off');
}
{ // .report command
  const S = await shop(); await saveProduct(S.ctx, product({ stock: null })); const [p] = await (await import('../dist/core/catalog.js')).listProducts(S.ctx);
  await orders.placeOrder(S.ctx, { customerId: 'c', customerName: 'Amaka', phone: null, chatId: '', address: 'x', source: 'manual', deliveryFee: 0, lines: [{ productId: p.id, title: 'Kenwood electric kettle', qty: 1, unitPrice: 9600 }] });
  S.say('.report'); await must(() => /📊 \*Today\*/.test(last(S))); assert.match(last(S), /1 new order/);
  await sleep(1100); S.say('.report week'); await must(() => /📊 \*Last 7 days\*/.test(last(S)));
  ok('.report and .report week answer in the owner’s own chat');
}
// ═══ C2. first connection: welcome the customer, tell the admin, only once ══════════════════════════════
{
  const { SessionManager } = await import('../dist/core/sessionManager.js');
  const { announceLinked, WELCOME_TEXT } = await import('../dist/core/welcome.js');
  const { createTenant, getTenant, patchTenant } = await import('../dist/store/tenants.js');
  const mk = async (id, num) => { const t = await createTenant({ id, number: num }); await patchTenant(id, { status: 'active' }); return { ...t, status: 'active' }; };
  const sm = new SessionManager(); const linked = []; sm.on('linked', (c) => linked.push(c.id));
  const openOn = async (t) => { const ctx = new TenantContext(t); const s = fakeSock(`${t.number}:1@s.whatsapp.net`); ctx.attach(s); const rt = { ctx, retries: 0, connecting: false, stopping: false, pairRequested: false, pairAttempts: 0, offlineTimer: undefined }; sm.runtimes.set(t.id, rt); await sm.onConnection(rt, s, { connection: 'open' }); clearInterval(rt.offlineTimer); return { ctx, sock: s, rt }; };
  const friend = await mk('friend1', '2348031111111');
  const first = await openOn(friend);
  assert.deepEqual(linked, ['friend1'], 'the first connection fires "linked"'); assert.ok((await getTenant('friend1')).welcomedAt > 0, 'and is remembered in the stored record');
  await sm.onConnection(first.rt, first.sock, { connection: 'open' });                                // a reconnect
  const again = await openOn(await getTenant('friend1'));                                           // even after a restart (fresh process, record re-read)
  assert.deepEqual(linked, ['friend1'], 'a reconnect or restart never fires it again');
  // the announcement: the customer's own chat + the admin
  const admin = await shop(); admin.ctx.tenant.number = process.env.ADMIN_NUMBER; admin.sock.user.id = `${process.env.ADMIN_NUMBER}:1@s.whatsapp.net`;
  await announceLinked({ list: () => [admin.ctx] }, first.ctx);
  const mine = first.sock.sent.filter((x) => x.jid === '2348031111111@s.whatsapp.net'); assert.equal(mine.length, 1); assert.equal(mine[0].content.text, WELCOME_TEXT); assert.match(WELCOME_TEXT, /Type \*\.menu\*/);
  const note = admin.sock.sent.filter((x) => x.jid === `${process.env.ADMIN_NUMBER}@s.whatsapp.net`).map((x) => x.content.text); assert.deepEqual(note, ['✅ *friend1* (2348031111111) is linked and online.']);
  // the admin's own number gets neither (it already gets the "Bot online" note)
  const before = admin.sock.sent.length; await announceLinked({ list: () => [admin.ctx] }, admin.ctx); assert.equal(admin.sock.sent.length, before);
  ok('first connection: the customer is welcomed in their own chat and the admin is told, exactly once (not on reconnects or restarts); the admin’s own number is skipped');
}

// ═══ C3. a plan that has ended stays ended ══════════════════════════════════════════════════════════════
{
  const { SessionManager } = await import('../dist/core/sessionManager.js');
  const adminPlugin = (await import('../dist/plugins/admin.js')).default;
  const { createTenant, getTenant, patchTenant } = await import('../dist/store/tenants.js');
  const sm = new SessionManager(); sm.connect = async (rt) => { rt.ctx.markOnline?.(); };            // the real manager, no network
  const mkT = async (id, num, expiresAt, status = 'active') => { await createTenant({ id, number: num, expiresAt }); await patchTenant(id, { status }); return getTenant(id); };
  // 1. a trial that ended is never started, whoever asks
  const old = await mkT('old1', '2348022222222', Date.now() - 3 * DAY);
  assert.equal(await sm.start(old), undefined); assert.equal((await getTenant('old1')).status, 'expired'); assert.equal(sm.list().length, 0);
  // 2. the admin's Start / Restart do not revive it; Extend does
  const ctl = new TenantContext({ id: 'control', number: process.env.ADMIN_NUMBER, status: 'active', plan: 't', expiresAt: null, createdAt: 0, sudo: [] }); const csock = fakeSock(`${process.env.ADMIN_NUMBER}:1@s.whatsapp.net`); ctl.attach(csock); ctl.markOnline();
  const host = new PluginHost({ sessions: sm }); [corePlugin, adminPlugin, menuPlugin].forEach((p2) => host.register(p2)); host.onSocket(ctl, csock); bs.registerPromptListener(csock);
  const adminSay = async (t, expect) => { const n = csock.sent.length; csock.ev.emit('messages.upsert', { messages: [msg({ chat: `${process.env.ADMIN_NUMBER}@s.whatsapp.net`, fromMe: true, text: t })], type: 'notify' }); await must(() => csock.sent.length > n && expect.test(csock.sent.at(-1).content.text)); await sleep(1100); };
  await adminSay('.admin resume old1', /plan ended on \d{4}-\d{2}-\d{2}\. Extend it first/); assert.equal(sm.list().length, 0); assert.equal((await getTenant('old1')).status, 'expired');
  await adminSay('.admin restart old1', /plan ended on/); assert.equal(sm.list().length, 0);
  await adminSay('.admin extend old1 7', /Extended by 7 days/); assert.deepEqual(sm.list().map((c) => c.id), ['old1']); assert.equal((await getTenant('old1')).status, 'active'); assert.ok((await getTenant('old1')).expiresAt > Date.now());
  // 3. a running session whose date passes is stopped by the sweep, and one broken record can't stop the sweep reaching the others
  sm.runtimes.set('broken', { ctx: { id: 'broken', get tenant() { throw new Error('boom'); }, log: { warn() {}, error() {}, info() {} } }, stopping: false });
  const run = await mkT('run1', '2348033333333', Date.now() + DAY); await sm.start(run); assert.ok(sm.list().some((c) => c.id === 'run1'));
  await patchTenant('run1', { expiresAt: Date.now() - 1_000 }); await sm.enforcePlans(); sm.runtimes.delete('broken');
  assert.ok(!sm.list().some((c) => c.id === 'run1'), 'stopped by the sweep'); assert.equal((await getTenant('run1')).status, 'expired');
  // 4. a session that reconnects after its end date goes no further: no "online", no welcome
  const online = [], linked2 = []; sm.on('online', (c) => online.push(c.id)); sm.on('linked', (c) => linked2.push(c.id));
  const re = await mkT('re1', '2348044444444', Date.now() + DAY); const rctx = new TenantContext(re); const rs = fakeSock(`${re.number}:1@s.whatsapp.net`); rctx.attach(rs);
  const rrt = { ctx: rctx, retries: 0, connecting: false, stopping: false, pairRequested: false, pairAttempts: 0 }; sm.runtimes.set('re1', rrt);
  await patchTenant('re1', { expiresAt: Date.now() - 1_000 }); await sm.onConnection(rrt, rs, { connection: 'open' });
  assert.ok(!sm.runtimes.has('re1')); assert.equal((await getTenant('re1')).status, 'expired'); assert.deepEqual([online, linked2], [[], []]);
  // 5. a customer extended while running keeps running (the live copy learns the new date)
  const ext = await mkT('ext1', '2348055555555', Date.now() + 60_000); await sm.start(ext); await adminSay('.admin extend ext1 30', /Extended by 30 days/);
  assert.ok(sm.list().find((c) => c.id === 'ext1').tenant.expiresAt > Date.now() + 20 * DAY); await sm.enforcePlans(); assert.ok(sm.list().some((c) => c.id === 'ext1'));
  ok('expired plans: never started, never revived by Start/Restart (the admin is told to extend), stopped by the sweep even past a broken record, stopped on reconnect, and an extension takes effect at once');
}

// ═══ D. the dashboard screens, driven through the real numbered menus ═══════
const optionsOf = (t) => [...t.matchAll(/^((?:[0-9]\uFE0F?\u20E3)+)  \*(.+)\*$/gmu)].map((m) => [Number([...m[1].matchAll(/([0-9])\uFE0F?\u20E3/gu)].map((x) => x[1]).join('')), m[2]]);
const lastOwn = (S) => toOwner(S).at(-1) ?? '';
/** Press the option whose label matches; waits for the next message to the owner and returns it. */
async function press(S, label, expect) {
  const hit = optionsOf(lastOwn(S)).find(([, l]) => (label instanceof RegExp ? label.test(l) : l === label));
  assert.ok(hit, `no option ${label} in:\n${lastOwn(S)}`);
  const n = toOwner(S).length; S.say(String(hit[0]));
  await must(() => toOwner(S).length > n && (!expect || expect.test(lastOwn(S))));
  return lastOwn(S);
}
async function typeIn(S, text, expect) { const n = toOwner(S).length; S.say(text); try { await must(() => toOwner(S).length > n && (!expect || expect.test(lastOwn(S)))); } catch (e) { throw new Error(`${e.message}\n   after typing ${JSON.stringify(text)}; last messages to the owner:\n${toOwner(S).slice(-2).join('\n-----\n')}`); } return lastOwn(S); }
async function open(S, cmd, expect, chat) { await sleep(1100); const n = toOwner(S).length; S.say(cmd, chat); await must(() => toOwner(S).length > n && expect.test(lastOwn(S))); return lastOwn(S); }
const order = (S, k, name, p, qty, extra = {}) => orders.placeOrder(S.ctx, { customerId: `2347070000${String(k).padStart(3, '0')}`, customerName: name, phone: `2347070000${String(k).padStart(3, '0')}`, chatId: S.cust(k), address: 'Ikeja', source: 'ai', deliveryFee: 0, lines: [{ productId: p.id, title: 'Kenwood electric kettle', qty, unitPrice: 9600 }], ...extra });
async function dashShop(opts = {}) {
  const S = await shop({ aiMode: 'off', ...opts });
  S.kettle = product({ stock: 5, postedAt: Date.now(), createdAt: Date.now() }); S.table = product({ rawCaption: 'laptop table with drawer,8.000', stock: null });
  await saveProduct(S.ctx, S.kettle); await saveProduct(S.ctx, S.table); await addVendor(S.ctx, 'VG@g.us', 'Shoe Plug');
  return S;
}

{ // orders: list, detail, paid / delivered messages, payment details, note, cancel + stock, past orders
  const S = await dashShop();
  const o1 = await order(S, 1, 'Amaka', S.kettle, 2), o2 = await order(S, 2, 'Bola', S.table, 1, { lines: [{ productId: S.table.id, title: 'Laptop table with drawer', qty: 1, unitPrice: 9600 }] }), o3 = await order(S, 3, 'Chidi', S.kettle, 3);
  assert.deepEqual([o1.order.number, o2.order.number, o3.order.number], [1001, 1002, 1003]); assert.equal(o3.soldOut[0], 'Kenwood electric kettle');
  let t = await open(S, '.menu', /Reseller dashboard|Acme Home/); assert.match(t, /Orders \(3 open\)/);
  t = await press(S, /Orders/, /Open orders/); assert.match(t, /3 orders · ₦57,600 to collect/);
  assert.deepEqual(optionsOf(t).slice(0, 3).map(([, l]) => l), ['#1003 · Chidi', '#1002 · Bola', '#1001 · Amaka']);
  for (const part of ['#1001 · Amaka', '#1002 · Bola', '#1003 · Chidi', '⏳ pending · 2 × Kenwood electric kett… · ₦19,200']) assert.ok(t.includes(part), part);
  t = await press(S, /#1001/, /Order #1001/);
  for (const part of ['taken by the assistant', 'Customer: Amaka (+2347070000001)', 'Chat: https://wa.me/2347070000001', 'Items: 2 × Kenwood electric kettle — ₦19,200', '*Total: ₦19,200*', 'Address: Ikeja']) assert.ok(t.includes(part), part);
  assert.deepEqual(optionsOf(t).map(([, l]) => l), ['✅ Mark as paid', '🚚 Mark as delivered', '💳 Send payment details', '📝 Add a note', '❌ Cancel this order', '⬅️ Back']);
  t = await press(S, /Mark as paid/, /Marked as paid\. The customer was told\./);
  await must(() => toCust(S, 1).some((x) => /We’ve received your payment for order #1001/.test(x)));
  assert.ok(!optionsOf(t).some(([, l]) => /Mark as paid|Send payment details/.test(l)), 'a paid order no longer offers "paid" or "send payment details"');
  t = await press(S, /Mark as delivered/, /Marked as delivered\./); await must(() => toCust(S, 1).some((x) => /order #1001 has been delivered.*Acme Home/.test(x)));
  assert.ok(!optionsOf(t).some(([, l]) => /Cancel this order/.test(l)), 'a delivered order can’t be cancelled');
  // order 2: payment details + a note
  await open(S, '.orders', /Open orders/); await press(S, /#1002/, /Order #1002/);
  await press(S, /Send payment details/, /Payment details sent to the customer/); await must(() => toCust(S, 2).some((x) => x.startsWith('💳 *Order #1002* — total ₦9,600\nGTBank 0123456789 Acme Home')));
  await press(S, /Add a note/, /Write a note/); t = await typeIn(S, 'Call before delivery', /Note saved/); assert.equal((await orders.getOrder(S.ctx, o2.order.id)).note, 'Call before delivery'); assert.match(t, /Note: Call before delivery/);
  // order 3 sold out the kettle: cancelling gives the stock back and the item goes back on sale
  let k = await getProduct(S.ctx, S.kettle.id); assert.deepEqual([k.stock, k.status], [0, 'soldout']);
  await open(S, '.orders', /Open orders/); await press(S, /#1003/, /Order #1003/); t = await press(S, /Cancel this order/, /Cancel order #1003/); t = await press(S, /Yes, cancel it/, /Order cancelled and stock returned/);
  k = await getProduct(S.ctx, S.kettle.id); assert.deepEqual([k.stock, k.status], [3, 'posted']);
  // order updates OFF: nothing goes to the customer
  const o4 = await order(S, 4, 'Dayo', S.table, 1); await updateSettings(S.ctx, { orderUpdates: false });
  await open(S, '.orders', /Open orders/); await press(S, /#1004/, /Order #1004/); t = await press(S, /Mark as paid/, /Marked as paid\./); assert.ok(!/customer was told/.test(t)); await sleep(80); assert.equal(toCust(S, 4).length, 0);
  // past orders
  await open(S, '.orders', /Open orders/); t = await press(S, /Past orders/, /Past orders/); assert.ok(t.includes('#1001 · Amaka') && t.includes('#1003 · Chidi') && t.includes('❌ cancelled') && t.includes('✅ delivered'));
  ok('dashboard Orders: list, detail, Mark paid / delivered (customer told only when Order updates is on), Send payment details, Add a note, Cancel returns stock and puts the item back on sale, Past orders');
}
{ // paging and .orders from a group
  const S = await dashShop(); for (let k = 1; k <= 8; k++) await order(S, k, `Cust${k}`, S.table, 1);
  let t = await open(S, '.orders', /Open orders/, 'GRP@g.us'); assert.match(t, /8 orders · .* · page 1 of 2/); assert.ok(t.includes('#1008') && !t.includes('#1001'), 'newest first');
  assert.equal(S.sock.sent.filter((x) => x.jid === 'GRP@g.us').length, 0, '.orders typed in a group answers in the own chat only');
  t = await press(S, /Next page/, /page 2 of 2/); assert.ok(t.includes('#1001') && !t.includes('#1008')); t = await press(S, /Previous page/, /page 1 of 2/);
  ok('dashboard Orders: pages of six; .orders typed in a group opens in the owner’s own chat and posts nothing in the group');
}
{ // manual order
  const S = await dashShop({ deliveryFee: 2000 });
  await open(S, '.orders', /Open orders/); let t = await press(S, /New order/, /Log an order you took yourself/); t = await press(S, /Search for the item/, /Type part of the item/);
  t = await typeIn(S, 'zzzzz', /No item matched/); t = await press(S, /Search for the item/, /Type part of the item/);
  t = await typeIn(S, 'kettle', /Which item\?/); assert.ok(t.includes('Kenwood electric kettle') && t.includes('₦9,600') && !t.includes('8,000'), 'the item list shows the clean name and the reseller price, never the vendor price');
  t = await press(S, /Kenwood electric kettle/, /How many\?/);
  t = await typeIn(S, '9', /Customer’s name\?/);   // 9 is allowed here: the stock check happens when the order is placed
  t = await typeIn(S, 'Bola', /phone number with country code/);
  await typeIn(S, '08031234567', /phone number with country code/); assert.match(toOwner(S).at(-2), /Start with the country code, not 0.*Try again/, 'a local-format number is refused with a hint, then the question is asked again');
  t = await typeIn(S, '2348031234567', /Delivery address/);
  t = await typeIn(S, 'Lekki Phase 1', /Only 5 left in stock/);
  assert.equal((await orders.listOrders(S.ctx, {})).length, 0, 'a refused order leaves nothing behind'); assert.equal((await getProduct(S.ctx, S.kettle.id)).stock, 5);
  // now a good one: 2 kettles, phone skipped, pickup
  await open(S, '.orders', /Open orders/); await press(S, /New order/, /Log an order/); await press(S, /Search for the item/, /Type part/); await typeIn(S, 'kettle', /Which item\?/); await press(S, /Kenwood electric kettle/, /How many\?/);
  await typeIn(S, '2', /Customer’s name\?/); await typeIn(S, 'Walk-in Tolu', /phone number/); await typeIn(S, '-', /Delivery address/); t = await typeIn(S, 'pickup', /Order #1001 created/);
  const [m] = await orders.listOrders(S.ctx, {}); assert.deepEqual([m.number, m.source, m.customerName, m.phone, m.chatId, m.address, m.deliveryFee, m.total, m.lines[0].title], [1001, 'manual', 'Walk-in Tolu', null, '', 'Pickup', 0, 19200, 'Kenwood electric kettle']);
  assert.equal((await getProduct(S.ctx, S.kettle.id)).stock, 3, 'stock reserved'); assert.match(t, /#1001 · Walk-in Tolu/);
  // with a delivery address the fee applies and the customer's chat is the given number
  await open(S, '.orders', /Open orders/); await press(S, /New order/, /Log an order/); await press(S, /Search for the item/, /Type part/); await typeIn(S, 'kettle', /Which item\?/); await press(S, /Kenwood electric kettle/, /How many\?/);
  await typeIn(S, '1', /name/); await typeIn(S, 'Bola', /phone number/); await typeIn(S, '2348031234567', /Delivery address/); await typeIn(S, 'Lekki Phase 1', /Order #1002 created/);
  const m2 = await orders.getOrder(S.ctx, (await orders.listOrders(S.ctx, {})).find((x) => x.number === 1002).id); assert.deepEqual([m2.chatId, m2.phone, m2.deliveryFee, m2.total], ['2348031234567@s.whatsapp.net', '2348031234567', 2000, 11600]);
  ok('dashboard New order: no match is explained; the list shows the clean name and reseller price; a local-format phone (0803…) is refused; over-stock is refused and leaves nothing; pickup/delivery fee, reserved stock and the customer’s chat id are right');
}
{ // stock
  const S = await dashShop(); const { stock } = { stock: await import('../dist/core/stock.js') };
  await open(S, '.menu', /Acme Home/); let t = await press(S, /Shop tools/, /Stock counts, reports/); t = await press(S, /Stock/, /Pick an item to set how many/);
  assert.ok(t.includes('Kenwood electric kettle') && t.includes('5 in stock') && /laptop table with drawer/.test(t) && t.includes('not tracked')); assert.ok(!t.includes('8,000') && !t.includes('8.000'), 'no vendor prices in the stock list');
  t = await press(S, /Kenwood/, /Stock: 5/);
  await press(S, /Set how many I have/, /How many do you have/); t = await typeIn(S, '3', /Stock set to 3/); assert.equal((await getProduct(S.ctx, S.kettle.id)).stock, 3);
  await press(S, /Set how many I have/, /How many do you have/); t = await typeIn(S, '0', /Stock is 0: marked sold out/); let k = await getProduct(S.ctx, S.kettle.id); assert.deepEqual([k.stock, k.status, k.stockSoldOut], [0, 'soldout', true]);
  t = await press(S, /Back on sale/, /Stock is 0\. Set how many you have first/); assert.equal((await getProduct(S.ctx, S.kettle.id)).status, 'soldout', '"back on sale" is refused while the count is 0');
  await press(S, /Set how many I have/, /How many do you have/); t = await typeIn(S, '4', /Stock set to 4/); k = await getProduct(S.ctx, S.kettle.id); assert.deepEqual([k.stock, k.status, k.stockSoldOut], [4, 'posted', false], 'more stock puts it back on sale');
  t = await press(S, /Mark sold out/, /Marked sold out/); k = await getProduct(S.ctx, S.kettle.id); assert.deepEqual([k.stock, k.status], [4, 'soldout']);
  assert.deepEqual(await stock.reserveStock(S.ctx, S.kettle.id, 1), { ok: false, available: 0 }, 'an item you marked sold out can’t be ordered even though a count is kept');
  t = await press(S, /Back on sale/, /Back on sale\./); assert.equal((await getProduct(S.ctx, S.kettle.id)).status, 'posted');
  t = await press(S, /Stop tracking/, /No longer tracked/); assert.equal((await getProduct(S.ctx, S.kettle.id)).stock, null);
  ok('dashboard Stock: list without vendor prices; set count; 0 sells out by itself; “back on sale” refused at 0; more stock restores it; manual sold-out blocks orders; stop tracking');
}
{ // reports screen
  const S = await dashShop(); await order(S, 1, 'Amaka', S.kettle, 1);
  await open(S, '.menu', /Acme Home/); await press(S, /Shop tools/, /Stock counts/); await press(S, /Reports/, /summary of what happened/); let t = await press(S, /Today/, /1 new order/);
  assert.match(t, /Open orders: 1 \(₦9,600\)/); assert.ok(!/Low stock/.test(t), '4 left is not low');
  t = await press(S, /Refresh/, /1 new order/);
  ok('dashboard Reports: Today shows the seeded order and open value; Refresh works');
}
{ // broadcast list
  const S = await dashShop();
  await open(S, '.menu', /Acme Home/); await press(S, /Shop tools/, /Stock counts/); let t = await press(S, /Broadcast list/, /Broadcast list/);
  assert.match(t, /Broadcasts: ⏸️ OFF/); assert.match(t, /Subscribers: 0 · Limit: 50 a day/);
  t = await press(S, /Broadcasts: OFF/, /Broadcasts on/); assert.equal((await getSettings(S.ctx)).broadcastEnabled, true); assert.match(t, /Broadcasts: ✅ ON/);
  t = await press(S, /Subscribers \(0\)/, /Nobody has subscribed yet/);
  await press(S, /Add a subscriber/, /Their phone number/); await typeIn(S, '08031234567', /Their phone number/); assert.match(toOwner(S).at(-2), /Start with the country code, not 0/);
  await typeIn(S, '2348031234567', /Their name/); t = await typeIn(S, 'Chi', /Added/);
  assert.deepEqual((await bc.listSubscribers(S.ctx)).map((x) => [x.jid, x.name, x.phone]), [['2348031234567@s.whatsapp.net', 'Chi', '2348031234567']]); assert.match(t, /Chi/);
  await press(S, /Add a subscriber/, /Their phone number/); await typeIn(S, '2348031234567', /Their name/); t = await typeIn(S, '-', /already on the list/); assert.equal((await bc.listSubscribers(S.ctx)).length, 1);
  t = await press(S, /Chi/, /2348031234567/); t = await press(S, /Remove from the list/, /Removed/); assert.equal((await bc.listSubscribers(S.ctx)).length, 0);
  await bc.addSubscriber(S.ctx, S.cust(1), 'Amaka', null); await bc.addSubscriber(S.ctx, S.cust(2), 'Bola', null);
  await open(S, '.menu', /Acme Home/); await press(S, /Shop tools/, /Stock counts/); await press(S, /Broadcast list/, /Subscribers: 2/);
  t = await press(S, /Send new arrivals/, /Preview/);
  assert.ok(t.includes('🛍️ *New at Acme Home*') && t.includes('• Kenwood electric kettle — ₦9,600'), t); assert.ok(!t.includes('8,000') && !t.includes('8.000'), 'the digest never shows the vendor’s price');
  assert.match(t, /_Reply \*STOP\* to unsubscribe\._/); assert.match(t, /Goes to 2 subscribers/);
  t = await press(S, /Send to 2/, /Queued 2 messages/); const queued = await bc.listBroadcastJobs(S.ctx); assert.equal(queued.length, 2); assert.ok(queued.every((j) => j.state === 'pending' && !j.text.includes('8,000')));
  t = await press(S, /Write a message/, /Write your message/); t = await typeIn(S, 'Big sale this weekend!', /Preview/); assert.ok(t.includes('Big sale this weekend!')); await press(S, /Back/, /Broadcast list/);
  t = await press(S, /Daily limit/, /Most broadcast messages per day/); t = await typeIn(S, '25', /Daily limit: 25/); assert.equal((await getSettings(S.ctx)).broadcastDailyCap, 25);
  t = await press(S, /Broadcasts: ON/, /Broadcasts off/); t = await press(S, /Write a message/, /Write your message/); t = await typeIn(S, 'Hello', /Preview/); assert.match(t, /Broadcasts are OFF/); assert.ok(!optionsOf(t).some(([, l]) => /Send to/.test(l)), 'with broadcasts off there is no Send button');
  ok('dashboard Broadcast list: toggle, add subscriber (local-format number refused, duplicate noticed), remove, new-arrivals digest without vendor prices, queue, custom message, daily limit, no Send while off');
}
{ // settings + AI toggle + price bands
  const S = await dashShop();
  await open(S, '.menu', /Acme Home/); let t = await press(S, /Settings/, /^\*Settings\*/m);
  await press(S, /Delivery fee/, /Delivery fee added/); await typeIn(S, '1500', /Delivery fee: ₦1,500/); assert.equal((await getSettings(S.ctx)).deliveryFee, 1500);
  await press(S, /Payment details/, /Send your payment details/); await typeIn(S, 'Zenith 0011223344 Acme', /Payment details saved/); assert.equal((await getSettings(S.ctx)).paymentInfo, 'Zenith 0011223344 Acme');
  t = await press(S, /Order updates: ON/, /won’t be messaged/); assert.equal((await getSettings(S.ctx)).orderUpdates, false); assert.ok(optionsOf(t).some(([, l]) => /Order updates: OFF/.test(l)));
  t = await press(S, /Daily summary: ON/, /Daily summary off/); assert.equal((await getSettings(S.ctx)).summaryEnabled, false);
  await press(S, /Summary hour/, /after which hour/); await typeIn(S, '19', /Summary after 19:00/); assert.equal((await getSettings(S.ctx)).summaryHour, 19);
  // price bands with the client's table
  t = await press(S, /Price bands/, /No price bands/); t = await press(S, /Set my price bands/, /Send your bands/);
  t = await typeIn(S, '1000-7000 add 30 percent\n7100-12000 add 25 percent\n12100-19000 add 24 percent\n20000 upward 21 percent', /Saved 4 price bands/);
  assert.equal((await getSettings(S.ctx)).priceTiers.length, 4);
  const { renderProduct } = await import('../dist/core/render.js'); const cur = await getSettings(S.ctx);
  assert.equal(renderProduct(S.kettle, cur, null).price, 10_000, 'vendor ₦8,000 falls in the 25% band: ₦10,000');
  t = await press(S, /Try a price/, /What does the vendor charge/); t = await typeIn(S, '5000', /you sell at ₦6,500 \(\+30%/);
  t = await press(S, /Try a price/, /What does the vendor charge/); t = await typeIn(S, '7050', /you sell at ₦9,100 \(held level/);
  t = await press(S, /Set my price bands/, /Send your bands/); t = await typeIn(S, 'nonsense', /❌/); assert.equal((await getSettings(S.ctx)).priceTiers.length, 4, 'a bad table never overwrites the saved one');
  t = await press(S, /Clear/, /Cleared/); assert.deepEqual((await getSettings(S.ctx)).priceTiers, []); assert.equal(renderProduct(S.kettle, await getSettings(S.ctx), null).price, 9_600);
  // exact-profit bands through the screen
  t = await press(S, /Price bands/, /No price bands/).catch(async () => { await open(S, '.menu', /Acme Home/); await press(S, /Settings/, /^\*Settings\*/m); return press(S, /Price bands/, /./); });
  t = await press(S, /Set my price bands/, /Send your bands/); assert.match(t, /or an exact profit/);
  t = await typeIn(S, '1000-5000 add ₦1500\n5001-10000 add 2000', /Saved 2 price bands/); assert.match(t, /up to ₦5,000 → \+₦1,500 profit/); assert.match(t, /exactly that profit/);
  assert.deepEqual((await getSettings(S.ctx)).priceTiers, [{ upTo: 5000, markupPercent: 0, addAmount: 1500 }, { upTo: 10000, markupPercent: 0, addAmount: 2000 }]);
  assert.equal(renderProduct(S.kettle, await getSettings(S.ctx), null).price, 10_000, 'vendor ₦8,000 is in the ₦2,000 band');
  t = await press(S, /Try a price/, /What does the vendor charge/); t = await typeIn(S, '3333', /you sell at ₦4,833 \(\+₦1,500 profit, not rounded\)/);
  t = await press(S, /Set my price bands/, /Send your bands/); t = await typeIn(S, '1000-5000 add 200', /❌.*percentage or an amount/s); assert.equal((await getSettings(S.ctx)).priceTiers.length, 2, 'an ambiguous table is refused and the saved one stays');
  await press(S, /Clear/, /Cleared/);
  // AI screen: take orders
  await open(S, '.menu', /Acme Home/); await press(S, /AI customer care/, /AI customer care/); t = await press(S, /Take orders: ON/, /./); assert.equal((await getSettings(S.ctx)).aiTakeOrders, false); assert.ok(optionsOf(t).some(([, l]) => /Take orders: OFF/.test(l)));
  t = await press(S, /Take orders: OFF/, /./); assert.equal((await getSettings(S.ctx)).aiTakeOrders, true);
  ok('dashboard Settings: delivery fee, payment details, order updates, daily summary, summary hour; Price bands end to end (client’s table → prices, try a price, bad input keeps the saved table, clear); AI “Take orders” toggle');
}
// ═══ KI-17 regression: a restart in the middle of a broadcast must not leave it stuck ═══════
{
  const S = await shop({ broadcastEnabled: true }); const { notes, notify } = fakeNotes(); const deps = (now) => ({ now: () => now, notify, ...fixed });
  for (const [k, nm] of [[1, 'A'], [2, 'B'], [3, 'C']]) await bc.addSubscriber(S.ctx, S.cust(k), nm, null, T);
  await bc.createBroadcast(S.ctx, 'New arrivals this week', T);
  const [j1, j2, j3] = await bc.listBroadcastJobs(S.ctx); assert.ok(j1 && j2 && j3, 'control: three queued messages');
  const store = S.ctx.store('bcast_jobs');
  await store.set(j1.id, { ...j1, state: 'done', finishedAt: T });          // delivered before the crash
  await store.set(j2.id, { ...j2, state: 'sending', attempts: 1 });         // the process died while sending this one
  const before = S.sock.sent.length;
  assert.equal(await bc.recoverStaleBroadcasts(S.ctx, T + 1_000, deps(T + 1_000)), 1, 'exactly the interrupted message is recovered');
  const after = Object.fromEntries((await bc.listBroadcastJobs(S.ctx)).map((j) => [j.id, j]));
  assert.equal(after[j2.id].state, 'failed'); assert.match(after[j2.id].error, /Interrupted/); assert.equal(after[j2.id].finishedAt, T + 1_000);
  assert.equal(after[j3.id].state, 'pending', 'the rest of the broadcast carries on');
  assert.equal(S.sock.sent.length, before, 'recovery never re-sends (a duplicate looks worse than a miss)');
  assert.equal(notes.length, 0, 'not finished yet: no summary');
  assert.equal(await bc.recoverStaleBroadcasts(S.ctx, T + 2_000, deps(T + 2_000)), 0, 'running it again changes nothing');
  assert.equal((await bc.broadcastTick(S.ctx, deps(T + 60_000))).kind, 'sent');
  assert.deepEqual(notes.map(([k]) => k), [`bcast-done:${(await bc.listBroadcastJobs(S.ctx))[0].broadcastId}`]);
  assert.match(notes[0][1], /2 sent, 1 not delivered/, 'the interrupted message is counted as not delivered');
  ok('KI-17: a message left "sending" by a restart is marked failed (never re-sent), the rest continues, and the broadcast still finishes with an accurate summary');
}
{ // the interrupted message was the broadcast's last unfinished work: close it out straight away
  const S = await shop({ broadcastEnabled: true }); const { notes, notify } = fakeNotes();
  await bc.addSubscriber(S.ctx, S.cust(1), 'A', null, T); await bc.createBroadcast(S.ctx, 'Restock', T);
  const [j] = await bc.listBroadcastJobs(S.ctx); await S.ctx.store('bcast_jobs').set(j.id, { ...j, state: 'sending', attempts: 1 });
  assert.equal(await bc.recoverStaleBroadcasts(S.ctx, T + 1_000, { notify }), 1);
  assert.equal(notes.length, 1); assert.match(notes[0][1], /0 sent, 1 not delivered/);
  assert.equal(typeof businessPlugin.onTenantStart, 'function', 'the business plugin runs this recovery when a shop starts');
  const k = await shop({ broadcastEnabled: true }); await bc.addSubscriber(k.ctx, k.cust(1), 'A', null, T); await bc.createBroadcast(k.ctx, 'Restock', T);
  const [kj] = await bc.listBroadcastJobs(k.ctx); await k.ctx.store('bcast_jobs').set(kj.id, { ...kj, state: 'sending', attempts: 1 });
  await businessPlugin.onTenantStart(k.ctx);
  assert.equal((await bc.listBroadcastJobs(k.ctx))[0].state, 'failed', 'starting the shop recovers it');
  ok('KI-17: recovering the last unfinished message closes the broadcast with a summary; shop start triggers the recovery');
}
console.log(`\n${passed} stage-6 (part 2) checks passed`); process.exit(0);
