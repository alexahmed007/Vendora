// Stage 6, part 1: price bands, the order conversation (pure), stock and orders, and the assistant taking orders.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';

for (const v of ['MONGO_URL', 'POSTGRES_URL', 'MYSQL_URL', 'DB_URL']) {
  if (process.env[v]) { console.error(`Refusing to run: ${v} is set. Unset all database env vars.`); process.exit(1); }
}
process.env.DOTENV_CONFIG_PATH = '/nonexistent.env';
rmSync('./data', { recursive: true, force: true });
Object.assign(process.env, { ADMIN_NUMBER: '2348012345678', COMMAND_COOLDOWN_MS: '1', TIMEZONE: 'Africa/Lagos', AI_SETTINGS_CACHE_MS: '0', AI_GROUP_PER_10_MIN: '6' });

const tt = await import('../dist/lib/tierText.js');
const pe = await import('../dist/lib/pricingEngine.js');
const of = await import('../dist/lib/orderFlow.js');
const { rulesFor, renderProduct } = await import('../dist/core/render.js');
const stock = await import('../dist/core/stock.js');
const orders = await import('../dist/core/orders.js');
const oc = await import('../dist/core/orderChat.js');
const { saveProduct, getProduct } = await import('../dist/core/catalog.js');
const { addVendor } = await import('../dist/core/vendors.js');
const { addTarget } = await import('../dist/core/targets.js');
const { recordSent } = await import('../dist/core/queue.js');
const { getSettings, updateSettings } = await import('../dist/core/settings.js');
const { listLeads } = await import('../dist/core/leads.js');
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

// ═══ A. price bands: her table ═══════════════════════════════════════════════
const HER = `#1000-7000 add 30 percent 
# 7,100-12,000 add 25 percent 
#12,100-19,000 add 24 percent 
#20000 upward 21 percent`;
const parsed = tt.parseTierText(HER);
assert.deepEqual(parsed.tiers, [{ upTo: 7000, markupPercent: 30 }, { upTo: 12000, markupPercent: 25 }, { upTo: 19000, markupPercent: 24 }, { upTo: null, markupPercent: 21 }]);
assert.deepEqual(tt.describeTiers(parsed.tiers, '₦'), ['up to ₦7,000 → +30%', '₦7,001 to ₦12,000 → +25%', '₦12,001 to ₦19,000 → +24%', 'above ₦19,000 → +21%']);
for (const [text, want] of [
  ['20000+ 21%', [{ upTo: null, markupPercent: 21 }]], ['above 19000: 21', [{ upTo: null, markupPercent: 21 }]], ['up to 5k 30%', [{ upTo: 5000, markupPercent: 30 }]],
  ['1-5k +30%; 5.1k-9k add 25%', [{ upTo: 5000, markupPercent: 30 }, { upTo: 9000, markupPercent: 25 }]], ['₦2,000 to ₦8,000 plus 28 percent, 8,100 and above 20', [{ upTo: 8000, markupPercent: 28 }, { upTo: null, markupPercent: 20 }]],
]) assert.deepEqual(tt.parseTierText(text).tiers, want, text);
assert.match(tt.parseTierText('make it 30').error, /couldn’t read/); assert.match(tt.parseTierText('1000-5000 add 900 percent').error, /between 0 and 500/);
assert.match(tt.parseTierText('1-5000 30\n2-5000 25').error, /same price/); assert.match(tt.parseTierText('5000 upward 30\n9000 upward 20').error, /Only one band/);
assert.ok(parsed.notes.some((n) => /between two bands/.test(n)));
const bands = { ...pe.DEFAULT_RULES, tiers: parsed.tiers, roundingStep: 0 }, rounded = { ...bands, roundingStep: 100 };
const row = (rules, costs) => costs.map((c) => pe.resalePrice(c, rules));
assert.deepEqual(row(bands, [1000, 5000, 7000, 7100, 12000, 12100, 19000, 20000, 22000, 50000]), [1300, 6500, 9100, 8875, 15000, 15004, 23560, 24200, 26620, 60500]);
assert.deepEqual(row(rounded, [5000, 7050, 7100, 12100, 19500, 22000]), [6500, 8900, 8900, 15100, 23600, 26700]);
const s0 = { markupPercent: 15, priceTiers: parsed.tiers, roundingStep: 100, currencySymbol: '₦', contactLine: '', stripPhrases: [] };
assert.equal(rulesFor(s0, null).tiers.length, 4); assert.deepEqual(rulesFor(s0, { markupPercent: 10 }).tiers, []); assert.equal(rulesFor(s0, { markupPercent: 10 }).markupPercent, 10);
const prod = (caption, cost) => ({ id: 'x', rawCaption: caption, cost, manualPrice: null, parsed: [], status: 'posted', vendorChatId: 'v', media: [] });
assert.equal(renderProduct(prod('Kettle 5,000', 5000), { ...s0, shopInfo: '' }, null).price, 6500);
assert.equal(renderProduct(prod('Sofa # 22,000', 22000), s0, null).price, 26700);
assert.equal(renderProduct(prod('Sofa 22,000', 22000), s0, { markupPercent: 10 }).price, 24200);      // a vendor's own markup beats the bands
assert.equal(renderProduct(prod('Gadget $20 each', 20), s0, null).price, 23);                        // a dollar price ignores the naira bands: flat 15%, not the 30% band, and no ₦100 rounding
ok('price bands: her exact table parses; other ways of writing it; clear errors; every boundary gives the expected price (with and without rounding); a vendor override beats bands; foreign-currency prices ignore them');

// ═══ B. the order conversation (pure) ════════════════════════════════════════
{
  const env = { pushName: 'Amaka', deliveryFee: 2000, symbol: '₦' };
  const q = [['2', 2], ['two', 2], ['I want 3 kettles', 3], ['12', 12], ['a pair', 2], ['one', 1], ['5000', null], ['2 or 3', null], ['₦5k', null], ['hello', null], ['0', null]];
  for (const [t, want] of q) assert.equal(of.parseQty(t), want, t);
  const item = { productId: 'p1', title: 'Kenwood electric kettle', unitPrice: 9600, stock: null };
  let r = of.startDraft(item, 'I want to buy the kettle', env);
  assert.equal(r.draft.step, 'qty'); assert.match(r.reply, /Great choice! 🎉 \*Kenwood electric kettle\* is ₦9,600\.\nHow many would you like\? Send a number, or \*cancel\*\./);
  r = of.startDraft(item, 'I want 2', env); assert.equal(r.draft.step, 'name'); assert.equal(r.draft.qty, 2); assert.match(r.reply, /2 noted\.\nWhat name should I put on the order\? Reply with the name, or \*ok\* to use “Amaka”\./);
  r = of.startDraft({ ...item, stock: 1 }, 'I want 2', env); assert.equal(r.draft.step, 'qty'); assert.match(r.reply, /only 1 is left/);
  let d = of.startDraft(item, 'buy', env).draft;
  r = of.advanceDraft(d, 'two', env); assert.equal(r.draft.qty, 2); assert.equal(r.draft.step, 'name');
  r = of.advanceDraft(r.draft, 'ok', env); assert.equal(r.draft.name, 'Amaka'); assert.match(r.reply, /delivery address.*Delivery fee: ₦2,000/s);
  r = of.advanceDraft(r.draft, '12 Allen Avenue, Ikeja', env); assert.equal(r.draft.step, 'confirm');
  assert.equal(r.reply, ['🧾 *Order summary*', '2 × Kenwood electric kettle — ₦19,200', 'Delivery: ₦2,000', '*Total: ₦21,200*', 'Name: Amaka', 'Address: 12 Allen Avenue, Ikeja', '', 'Reply *yes* to confirm, or *cancel*.'].join('\n'));
  assert.equal(of.advanceDraft(r.draft, 'yes', env).event, 'confirmed');
  const pick = of.advanceDraft({ ...r.draft, step: 'address' }, 'I will come and pick it up', env); assert.match(pick.reply, /Pickup \(no delivery fee\)/); assert.match(pick.reply, /\*Total: ₦19,200\*/);
  for (const w of ['cancel', 'No', 'never mind', 'forget it', 'abeg cancel']) assert.equal(of.advanceDraft(of.startDraft(item, 'buy', env).draft, w, env).event, 'cancelled', w);
  const s1 = of.advanceDraft(of.startDraft(item, 'buy', env).draft, 'banana', env); assert.equal(s1.event, 'asked'); assert.equal(s1.draft.strikes, 1);
  assert.equal(of.advanceDraft(s1.draft, 'apple', env).event, 'handoff');
  assert.equal(of.advanceDraft(s1.draft, '3', env).draft.strikes, 0, 'a good answer clears the strikes');
  const limited = of.advanceDraft(of.startDraft({ ...item, stock: 2 }, 'buy', env).draft, '5', env); assert.match(limited.reply, /only 2 are left/); assert.equal(limited.draft.step, 'qty');
  assert.equal(of.advanceDraft({ ...d, step: 'name' }, 'What is your name?', env).event, 'asked'); // a question is not a name
  assert.match(of.nudgeText({ ...d, step: 'address' }), /Reply with your delivery address, or \*cancel\*/);
  ok('order conversation (pure): quantity (digits, words, "I want 3"), name (ok = WhatsApp name), address or pickup, summary with total, yes/cancel at any step, stock limit, two unusable answers hand over');
}

// ═══ C. stock and orders ═════════════════════════════════════════════════════
let tn = 0, pid = 0;
const mkCtx = () => { const n = ++tn; const sock = fakeSock(`23480300${String(n).padStart(5, '0')}:1@s.whatsapp.net`); const c = new TenantContext({ id: `ord${n}`, number: `23480300${String(n).padStart(5, '0')}`, status: 'active', plan: 't', expiresAt: null, createdAt: 0, sudo: [] }); c.attach(sock); c.markOnline(); return c; };
function fakeSock(userId) {
  const em = new EventEmitter();
  const sock = { ev: { on: (e, f) => em.on(e, f), off: (e, f) => em.off(e, f), emit: (e, p) => em.emit(e, p), removeAllListeners: () => em.removeAllListeners() }, user: { id: userId }, sent: [],
    async sendMessage(jid, content, opts) { const key = { id: `OUT${sock.sent.length + 1}`, remoteJid: jid, fromMe: true }; sock.sent.push({ jid, content, opts, key }); return { key, message: content }; } };
  return sock;
}
const mkProduct = (over = {}) => ({ id: `s${++pid}`, vendorChatId: 'VG@g.us', vendorName: 'Shoe Plug', sender: '1', createdAt: Date.now() - pid, updatedAt: Date.now(), status: 'posted', media: [], hashes: [`H${pid}`], rawCaption: 'Kenwood electric kettle 8,000', parsed: [], cost: 8000, manualPrice: null, needsReview: false, reposts: 0, priceHistory: [], sourceMessageIds: [`m${pid}`], ...over });
{
  const ctx = mkCtx(); const a = mkProduct({ stock: 3 }), free = mkProduct({ stock: null }), vend = mkProduct({ status: 'soldout' });
  for (const p of [a, free, vend]) await saveProduct(ctx, p);
  assert.deepEqual(await stock.reserveStock(ctx, a.id, 2), { ok: true, remaining: 1, justSoldOut: false });
  assert.deepEqual(await stock.reserveStock(ctx, a.id, 2), { ok: false, available: 1 });
  assert.deepEqual(await stock.reserveStock(ctx, a.id, 1), { ok: true, remaining: 0, justSoldOut: true });
  let got = await getProduct(ctx, a.id); assert.deepEqual([got.stock, got.status, got.stockSoldOut], [0, 'soldout', true]);
  await stock.releaseStock(ctx, a.id, 1); got = await getProduct(ctx, a.id); assert.deepEqual([got.stock, got.status, got.stockSoldOut], [1, 'posted', false]);
  assert.deepEqual(await stock.reserveStock(ctx, free.id, 50), { ok: true, remaining: null, justSoldOut: false });   // not tracked: never limited
  assert.deepEqual(await stock.reserveStock(ctx, vend.id, 1), { ok: false, available: 0 });                           // the vendor ran out
  const last = mkProduct({ stock: 1 }); await saveProduct(ctx, last);
  const both = await Promise.all([stock.reserveStock(ctx, last.id, 1), stock.reserveStock(ctx, last.id, 1)]);
  assert.equal(both.filter((r) => r.ok).length, 1, 'two customers can never both buy the last unit');
  await stock.setStock(ctx, last.id, 4); got = await getProduct(ctx, last.id); assert.deepEqual([got.stock, got.status], [4, 'posted']);
  await stock.setStock(ctx, last.id, 0); assert.equal((await getProduct(ctx, last.id)).status, 'soldout');
  await stock.setStock(ctx, last.id, null); got = await getProduct(ctx, last.id); assert.deepEqual([got.stock, got.status], [null, 'posted']);
  assert.deepEqual((await stock.lowStock(ctx)).map((x) => x.stock), []);
  await stock.setStock(ctx, a.id, 2); assert.deepEqual((await stock.lowStock(ctx)).map((x) => x.stock), [2]);
  ok('stock: reserve / release, tracked items sell out at 0 and come back with stock, untracked items are never limited, a vendor sold-out item can’t be ordered, the last unit goes to exactly one buyer');
}
{
  const ctx = mkCtx(); const a = mkProduct({ stock: 5, rawCaption: 'Item A 1,000' }), b = mkProduct({ stock: 1, rawCaption: 'Item B 2,000' });
  await saveProduct(ctx, a); await saveProduct(ctx, b);
  const base = { customerId: 'c1', customerName: 'Amaka', phone: '2347020000001', chatId: '2347020000001@s.whatsapp.net', address: 'Ikeja', source: 'ai' };
  const bad = await orders.placeOrder(ctx, { ...base, lines: [{ productId: a.id, title: 'Item A', qty: 1, unitPrice: 1200 }, { productId: b.id, title: 'Item B', qty: 3, unitPrice: 2400 }], deliveryFee: 0 });
  assert.deepEqual([bad.ok, bad.title, bad.available], [false, 'Item B', 1]); assert.equal((await getProduct(ctx, a.id)).stock, 5, 'an earlier line is given back when a later one fails');
  const o1 = await orders.placeOrder(ctx, { ...base, lines: [{ productId: a.id, title: 'Item A', qty: 2, unitPrice: 1200 }], deliveryFee: 500 });
  const o2 = await orders.placeOrder(ctx, { ...base, lines: [{ productId: b.id, title: 'Item B', qty: 1, unitPrice: 2400 }], deliveryFee: 0 });
  assert.deepEqual([o1.order.number, o2.order.number], [1001, 1002]); assert.deepEqual([o1.order.subtotal, o1.order.total, o1.order.status], [2400, 2900, 'pending']); assert.deepEqual(o2.soldOut, ['Item B']);
  assert.equal((await getProduct(ctx, a.id)).stock, 3);
  assert.equal((await orders.setOrderStatus(ctx, o1.order.id, 'paid')).order.status, 'paid'); assert.ok((await orders.getOrder(ctx, o1.order.id)).paidAt);
  assert.equal((await orders.setOrderStatus(ctx, o1.order.id, 'paid')).reason, 'Already paid.');
  const d = await orders.setOrderStatus(ctx, o1.order.id, 'delivered'); assert.ok(d.order.deliveredAt);
  assert.match((await orders.setOrderStatus(ctx, o1.order.id, 'cancelled')).reason, /already delivered/); assert.equal((await getProduct(ctx, a.id)).stock, 3);
  const cancelled = await orders.setOrderStatus(ctx, o2.order.id, 'cancelled'); assert.equal(cancelled.order.status, 'cancelled');
  const back = await getProduct(ctx, b.id); assert.deepEqual([back.stock, back.status], [1, 'posted']);       // stock returned, the item is on sale again
  const cod = await orders.placeOrder(ctx, { ...base, lines: [{ productId: a.id, title: 'Item A', qty: 1, unitPrice: 1200 }], deliveryFee: 0 }, Date.now());
  const dd = await orders.setOrderStatus(ctx, cod.order.id, 'delivered'); assert.ok(dd.order.paidAt, 'paid on delivery counts as paid');
  assert.deepEqual((await orders.listOrders(ctx, { status: ['delivered', 'cancelled'] })).map((x) => x.number).sort(), [1001, 1002, 1003]);
  ok('orders: numbered #1001+, totals with delivery fee, a failed line rolls back earlier reservations, paid → delivered, cancel returns stock and puts the item back on sale, delivered is final, cash on delivery');
}
