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
const { captionTitle } = await import('../dist/lib/productTitle.js');
const { parsePrices, pickPrimary } = await import('../dist/lib/priceParser.js');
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
assert.deepEqual(row(bands, [1000, 5000, 7000, 7100, 12000, 12100, 19000, 20000, 22000, 50000]), [1300, 6500, 9100, 9100, 15000, 15004, 23560, 24200, 26620, 60500]);
assert.deepEqual(row(rounded, [5000, 7050, 7100, 12100, 19500, 22000]), [6500, 9100, 9100, 15100, 23600, 26700]);
const s0 = { markupPercent: 15, priceTiers: parsed.tiers, roundingStep: 100, currencySymbol: '₦', contactLine: '', stripPhrases: [] };
assert.equal(rulesFor(s0, null).tiers.length, 4); assert.deepEqual(rulesFor(s0, { markupPercent: 10 }).tiers, []); assert.equal(rulesFor(s0, { markupPercent: 10 }).markupPercent, 10);
const prod = (caption, cost) => ({ id: 'x', rawCaption: caption, cost, manualPrice: null, parsed: [], status: 'posted', vendorChatId: 'v', media: [] });
assert.equal(renderProduct(prod('Kettle 5,000', 5000), { ...s0, shopInfo: '' }, null).price, 6500);
assert.equal(renderProduct(prod('Sofa # 22,000', 22000), s0, null).price, 26700);
assert.equal(renderProduct(prod('Sofa 22,000', 22000), s0, { markupPercent: 10 }).price, 24200);      // a vendor's own markup beats the bands
assert.equal(renderProduct(prod('Gadget $20 each', 20), s0, null).price, 23);                        // a dollar price ignores the naira bands: flat 15%, not the 30% band, and no ₦100 rounding
ok('price bands: her exact table parses; other ways of writing it; clear errors; every boundary gives the expected price (with and without rounding); a vendor override beats bands; foreign-currency prices ignore them');

// ═══ A2. price bands with an exact profit instead of a percentage ═══════════════════════════════════
{
  const flat = tt.parseTierText('1000-5000 add 1500\n5001-10000 add 2000\n10001 upward add 3000');
  assert.deepEqual(flat.tiers, [{ upTo: 5000, markupPercent: 0, addAmount: 1500 }, { upTo: 10000, markupPercent: 0, addAmount: 2000 }, { upTo: null, markupPercent: 0, addAmount: 3000 }]);
  assert.ok(flat.notes.some((n) => /exactly that profit/.test(n)));
  assert.deepEqual(tt.describeTiers(flat.tiers, '₦'), ['up to ₦5,000 → +₦1,500 profit', '₦5,001 to ₦10,000 → +₦2,000 profit', 'above ₦10,000 → +₦3,000 profit']);
  for (const [text, want] of [
    ['1k-5k add ₦1,500', [{ upTo: 5000, markupPercent: 0, addAmount: 1500 }]], ['1000-5000 add #1500', [{ upTo: 5000, markupPercent: 0, addAmount: 1500 }]], ['1000-5000 add N1500 flat', [{ upTo: 5000, markupPercent: 0, addAmount: 1500 }]],
    ['1000-5000 add 1500 naira', [{ upTo: 5000, markupPercent: 0, addAmount: 1500 }]], ['5k-10k add 2k', [{ upTo: 10000, markupPercent: 0, addAmount: 2000 }]], ['20000 upward add 3000 profit', [{ upTo: null, markupPercent: 0, addAmount: 3000 }]],
    ['1000-5000 add 30 percent\n5100-9000 add ₦1500', [{ upTo: 5000, markupPercent: 30 }, { upTo: 9000, markupPercent: 0, addAmount: 1500 }]],   // percent and amount bands can be mixed
    ['1000-5000 add 40', [{ upTo: 5000, markupPercent: 40 }]],                                                                                   // the old way: a small bare number is a percentage
  ]) assert.deepEqual(tt.parseTierText(text).tiers, want, text);
  assert.match(tt.parseTierText('1000-5000 add 200').error, /is 200 a percentage or an amount\?/, 'a bare 101–500 could be either: ask, never guess');
  assert.match(tt.parseTierText('1000-5000 add ₦300 percent').error, /not both/); assert.match(tt.parseTierText('1000-5000 add 20000000').error, /between 0 and 10,000,000/);
  // the price: exactly vendor + amount, even with rounding switched on; the percentage bands still round
  const rules = { ...pe.DEFAULT_RULES, tiers: tt.parseTierText('1000-5000 add 1500\n5001-10000 add 2000\n10001 upward 20%').tiers, roundingStep: 100 };
  assert.deepEqual([1000, 1250, 3333, 5000, 5001, 8050, 10000, 12000, 12345].map((c) => pe.resalePrice(c, rules)), [2500, 2750, 4833, 6500, 7001, 10050, 12000, 14400, 14900], 'exact profit (₦3,333 → ₦4,833, not rounded to ₦4,900); the % band still rounds up to ₦100');
  assert.equal(pe.resalePrice(2000, { ...rules, minMargin: 2000 }), 4000, 'a minimum margin larger than the band’s amount still wins');
  // vendor override beats the bands, and a dollar price ignores them
  const s1 = { markupPercent: 15, priceTiers: rules.tiers, roundingStep: 100, currencySymbol: '₦', contactLine: '', stripPhrases: [] };
  const pr = (caption, cost) => ({ id: 'x', rawCaption: caption, cost, manualPrice: null, parsed: [], status: 'posted', vendorChatId: 'v', media: [] });
  assert.equal(renderProduct(pr('Kettle 3,333', 3333), s1, null).price, 4833); assert.equal(renderProduct(pr('Kettle 8,000', 8000), s1, { markupPercent: 10 }).price, 8800); assert.equal(renderProduct(pr('Gadget $20 each', 20), s1, null).price, 23);
  ok('price bands with an exact profit: "add 1500" / "add ₦1,500" / "add 2k" parse; the price is exactly vendor + amount (no rounding), percent bands still round, bands can be mixed, a bare 101–500 is asked, contradictions refused, vendor override and minimum margin behave');
}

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
  assert.equal(r.reply, ['🧾 *Order summary*', '2 × Kenwood electric kettle — ₦19,200', 'Delivery: ₦2,000', '*Total: ₦21,200*', 'Name: Amaka', 'Address: 12 Allen Avenue, Ikeja', '', 'Reply *yes* to confirm, *add* to add another item, or *cancel*.'].join('\n'));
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

// ═══ B2. item titles never carry a price ═════════════════════════════════════
{
  const cases = [['Kenwood electric kettle 8,000', 'Kenwood electric kettle'], ['Kenwood electric kettle ₦9,600', 'Kenwood electric kettle'], ['🔥🔥 Samsung Galaxy A54 128GB - #85,000 🔥', 'Samsung Galaxy A54 128GB'],
    ['Iphone 13 pro max\n₦450,000', 'Iphone 13 pro max'], ['Price: 8.000\nlaptop table with drawer', 'laptop table with drawer'], ['Ssk50 sandals price: 5k', 'Ssk50 sandals'], ['NEW ARRIVAL!!! Air fryer 4L @ 21,000 only', 'NEW ARRIVAL!!! Air fryer 4L'], ['', 'item'], ['12,000', 'item']];
  for (const [c, want] of cases) assert.equal(captionTitle(c), want, JSON.stringify(c));
  assert.equal(captionTitle('x'.repeat(80)).length, 50); assert.equal(captionTitle('abcdefghij', 5), 'abcd…');
  ok('item titles: prices (vendor or reseller), emoji clutter and “price:” words are stripped; model names and codes stay; always short');
}

// ═══ B3. real captions from the first pilot (a TV's "4k" and an iPhone priced in millions) ═════════════════
{
  const primary = (c) => pickPrimary(parsePrices(c))?.value ?? null;
  const TV = 'STILL AVAILABLE 🔊🔊🔊\n\nHisense 55 inches Ultra-HD 4k frameless Smart TV, no defect\n\nFixed price: 395k\nOkota Lagos';
  assert.deepEqual(parsePrices(TV).map((m) => m.value), [395_000], '"4k" next to Ultra-HD is a resolution: only one price is found');
  assert.equal(primary(TV), 395_000);
  const IPHONE = '📷 1 photo\niPhone 17 Pro | 256gb | Physical + ESim FU | 89 BH | 652 CC | Cosmic Orange with Box | 1.320M @ Ikeja\n\n08089782988';
  assert.deepEqual(parsePrices(IPHONE).map((m) => m.value), [1_320_000], '1.320M is 1,320,000; 256gb, 89 BH, 652 CC and the phone number are not prices');
  const cases = [['iPhone 15 pro max 256gb 1.1M', 1_100_000], ['Toyota Camry 2008 N2.5m', 2_500_000], ['Lexus RX350 2 million naira', 2_000_000], ['Price: 1.2m', 1_200_000], ['Samsung 55 inch UHD Smart TV 4K 280,000', 280_000],
    ['Phone with 4k video recording 650k', 650_000], ['Projector 4k 85k', 85_000], ['TV 4K 150k', 150_000], ['4k Camera drone ₦450,000', 450_000],
    ['5M HDMI cable 3,500', 3_500], ['Rope 1.5m long 2,000', 2_000], ['Generator 2m cable 45k', 45_000],       // lengths are not millions
    ['Sandals 4k', 4_000], ['TV bracket 4k', 4_000], ['Wireless earbuds 5k', 5_000], ['Plain 8k', 8_000]];   // real small prices still work
  for (const [c, want] of cases) assert.equal(primary(c), want, c);
  // a price written right after "price" beats an unlabelled one, whatever the order
  assert.equal(primary('Hisense TV 55 inches 4k 3k\nFixed price: 395k'), 395_000);
  // end to end: what the customer would see
  const { renderProduct } = await import('../dist/core/render.js'); const { DEFAULT_SETTINGS } = await import('../dist/core/settings.js'); const st = { ...DEFAULT_SETTINGS, markupPercent: 20, roundingStep: 100, priceTiers: [] };
  const bare = (rawCaption, cost) => ({ id: 'pilot', vendorChatId: 'V@g.us', vendorName: 'V', sender: '1', createdAt: 0, updatedAt: 0, status: 'posted', media: [], hashes: [], rawCaption, parsed: [], cost, manualPrice: null, needsReview: false, reposts: 0, priceHistory: [], sourceMessageIds: [] });
  const tv = renderProduct(bare(TV, 395_000), st, null); assert.equal(tv.price, 474_000); assert.ok(!tv.caption.includes('₦4,000') && !tv.caption.includes('395') && tv.caption.includes('Ultra-HD 4k') && tv.caption.includes('Fixed price: ₦474,000'), tv.caption);
  const ip = renderProduct(bare(IPHONE, 1_320_000), st, null); assert.equal(ip.price, 1_584_000); assert.ok(ip.caption.includes('₦1,584,000') && !ip.caption.includes('1.320M'), ip.caption);
  ok('pilot captions: a TV’s "4k" is not a price (one price, ₦395k → ₦474k), an iPhone at "1.320M" is ₦1,320,000 (→ ₦1,584,000), lengths like "5M cable" are not millions, small real prices still parse');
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
  assert.deepEqual((await stock.lowStock(ctx)).map((x) => x.stock), [1]);   // item a still holds 1 after the release above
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

// ═══ D. the assistant takes orders (core/aicare + core/orderChat + plugins/aicare) ═══════════════════════
let seq = 0;
const msg = ({ id, chat, text, from, fromMe = false, ts = Date.now(), extra, pushName = 'Amaka' }) => ({ key: { id: id ?? `M${++seq}`, remoteJid: chat, fromMe, participant: from }, message: extra ?? { conversation: text }, messageTimestamp: Math.floor(ts / 1000), pushName });
const up = (sock, messages, type = 'notify') => sock.ev.emit('messages.upsert', { messages, type });
const aiCalls = []; let aiScript = [];
const fakeAi = { providers: 1, async complete(req) { aiCalls.push(req); const n = aiScript.shift(); if (n instanceof Error) throw n; return n ?? 'Yes, it comes in white as well. 😊'; } };
aiMod.setAiClient(fakeAi);
const fakeSessions = { start: async () => ({}), stop: async () => {}, halt: async () => {}, get: () => undefined, list: () => [] };
let shopN = 0, dpid = 0;
const dProduct = (over = {}) => ({ id: `d${++dpid}`, vendorChatId: 'VG@g.us', vendorName: 'Shoe Plug', sender: '1', createdAt: Date.now() - dpid, updatedAt: Date.now(), status: 'posted', media: [], hashes: [`DH${dpid}`], rawCaption: 'Kenwood electric kettle 8,000', parsed: [], cost: 8000, manualPrice: null, needsReview: false, reposts: 0, priceHistory: [], sourceMessageIds: [`dm${dpid}`], ...over });
async function shopD(opts = {}, kettleStock = 5) {
  const n = ++shopN; const number = `23480400${String(n).padStart(5, '0')}`;
  const sock = fakeSock(`${number}:1@s.whatsapp.net`);
  const ctx = new TenantContext({ id: `shopd${n}`, number, status: 'active', plan: 't', expiresAt: null, createdAt: 0, sudo: [] }); ctx.attach(sock); ctx.markOnline();
  const host = new PluginHost({ sessions: fakeSessions });
  [corePlugin, menuPlugin, { ...businessPlugin, schedules: [] }, { ...aic.default, schedules: [] }].forEach((p) => host.register(p));
  host.onSocket(ctx, sock); bs.registerPromptListener(sock);
  await updateSettings(ctx, { markupPercent: 20, roundingStep: 100, brandName: 'Acme Home', contactLine: 'Order: 0901 111 2222', hoursStart: 0, hoursEnd: 0, shopInfo: 'Delivery within Lagos is ₦2,000. Pay by bank transfer.', aiMode: 'always', aiTakeOrders: true, deliveryFee: 2000, paymentInfo: 'GTBank 0123456789 Acme Home', ...opts });
  const kettle = dProduct({ stock: kettleStock }); const table = dProduct({ rawCaption: 'laptop table with drawer,8.000', stock: null });
  await saveProduct(ctx, kettle); await saveProduct(ctx, table);
  await addVendor(ctx, 'VG@g.us', 'Shoe Plug'); await addTarget(ctx, 'CUST@g.us', 'Buyers');
  await recordSent(ctx, kettle.id, 'CUST@g.us', ['GMSG1']);
  const own = `${number}@s.whatsapp.net`;
  const cust = (k) => `23470500${String(k).padStart(5, '0')}@s.whatsapp.net`;
  const dm = (k, text, extra = {}) => up(sock, [msg({ chat: cust(k), from: undefined, text, ...extra })]);
  const run = (now = Date.now() + 5_000, ai = fakeAi) => aic.sweep(ctx, { ai, now, sleep: async () => {} });
  /** One customer message, then the assistant's turn. Returns the sweep outcomes. */
  const say = async (k, text, extra) => { dm(k, text, extra); await sleep(60); return run(); };
  return { n, number, sock, ctx, kettle, table, own, cust, dm, run, say };
}
const drafting = (S, k) => oc.hasActiveOrder(S.ctx, S.cust(k), S.cust(k).split('@')[0]);   // drafts are keyed by chat + the customer's bare phone number
const ownerMsgs = (S) => S.sock.sent.filter((x) => x.jid === S.own).map((x) => x.content.text);
const custMsgs = (S, k) => S.sock.sent.filter((x) => x.jid === S.cust(k)).map((x) => x.content.text);
const lastTo = (S, k) => custMsgs(S, k).at(-1) ?? '';

{ // 1–5: the happy path, end to end, no model involved
  const S = await shopD(); aiCalls.length = 0;
  let o = await S.say(1, 'I want to buy the kenwood kettle');
  assert.deepEqual(o.map((x) => x.reason), ['order-started']);
  assert.equal(lastTo(S, 1), 'Great choice! 🎉 *Kenwood electric kettle* is ₦9,600. (only 5 left)\nHow many would you like? Send a number, or *cancel*.');   // the title carries no price; "(only N left)" shows when 1–5 are in stock
  o = await S.say(1, '2'); assert.deepEqual(o.map((x) => x.reason), ['order-step']);
  assert.match(lastTo(S, 1), /^2 × Kenwood electric kettle noted\. What name should I put on the order\? Reply with the name, or \*ok\* to use “Amaka”\./);
  o = await S.say(1, 'ok'); assert.deepEqual(o.map((x) => x.reason), ['order-step'], '"ok" at the name step means "use my WhatsApp name", it is not skipped as a no-reply');
  assert.match(lastTo(S, 1), /Delivery fee: ₦2,000\./);
  o = await S.say(1, '12 Allen Avenue, Ikeja'); assert.deepEqual(o.map((x) => x.reason), ['order-step']);
  assert.equal(lastTo(S, 1), ['🧾 *Order summary*', '2 × Kenwood electric kettle — ₦19,200', 'Delivery: ₦2,000', '*Total: ₦21,200*', 'Name: Amaka', 'Address: 12 Allen Avenue, Ikeja', '', 'Reply *yes* to confirm, *add* to add another item, or *cancel*.'].join('\n'));
  assert.equal(drafting(S, 1), true, 'the draft is alive at the confirm step');
  assert.equal((await orders.listOrders(S.ctx, {})).length, 0, 'nothing is saved before the customer says yes');
  o = await S.say(1, 'yes'); assert.deepEqual(o.map((x) => x.reason), ['order-confirmed']); assert.ok(o[0].orderId);
  assert.match(lastTo(S, 1), /^✅ \*Order #1001 received!\*\n2 × Kenwood electric kettle · Total \*₦21,200\*\./); assert.match(lastTo(S, 1), /💳 Payment details:\nGTBank 0123456789 Acme Home/);
  const all = await orders.listOrders(S.ctx, {}); assert.equal(all.length, 1);
  assert.deepEqual([all[0].number, all[0].total, all[0].source, all[0].status, all[0].customerName, all[0].address], [1001, 21200, 'ai', 'pending', 'Amaka', '12 Allen Avenue, Ikeja']);
  assert.equal((await getProduct(S.ctx, S.kettle.id)).stock, 3, 'stock 5 → 3');
  const note = ownerMsgs(S).find((t) => t.includes('🛒 *New order #1001*')); assert.ok(note, 'the owner is told privately');
  assert.match(note, /= \*₦21,200\*/); assert.match(note, /https:\/\/wa\.me\/\d+/);
  assert.equal((await listLeads(S.ctx)).length, 0, 'a confirmed order is not a lead'); assert.equal(aiCalls.length, 0, 'the order flow never calls the model');
  assert.equal(drafting(S, 1), false, 'the draft is gone once the order is placed');
  ok('assistant order flow: item → quantity → name (ok) → address → summary → yes: order #1001 saved (source ai), stock reserved, owner notified with a wa.me link, payment details sent, no lead, no model call');
}

{ // 6: a question in the middle of an order is answered by the assistant, then the customer is steered back
  const S = await shopD(); aiCalls.length = 0;
  await S.say(2, 'I want to buy the kenwood kettle');
  const o = await S.say(2, 'is it available in white?');
  assert.deepEqual(o.map((x) => x.reason), ['answered']); assert.equal(aiCalls.length, 1, 'the model answers the side question');
  assert.equal(lastTo(S, 2), 'Yes, it comes in white as well. 😊\n\n↩️ Still want to order the Kenwood electric kettle? Reply with the quantity (a number), or *cancel*.');
  assert.equal(drafting(S, 2), true, 'the draft survives the side question');
  const o2 = await S.say(2, '1'); assert.deepEqual(o2.map((x) => x.reason), ['order-step']); assert.match(lastTo(S, 2), /^1 × Kenwood electric kettle noted\./);
  ok('assistant order flow: a side question mid-order is answered by the model, followed by a nudge back, and the order carries on');
}
{ // 7: cancel
  const S = await shopD(); await S.say(3, 'I want to buy the kenwood kettle'); await S.say(3, '2');
  const o = await S.say(3, 'cancel'); assert.deepEqual(o.map((x) => x.reason), ['order-cancelled']); assert.match(lastTo(S, 3), /cancelled that/);
  assert.equal(drafting(S, 3), false); assert.equal((await orders.listOrders(S.ctx, {})).length, 0); assert.equal((await getProduct(S.ctx, S.kettle.id)).stock, 5, 'nothing was reserved');
  ok('assistant order flow: "cancel" mid-order clears the draft; no order, no stock taken');
}
{ // 8: stock limits, and two customers confirming the LAST unit
  const S = await shopD({}, 1);
  await S.say(4, 'I want to buy the kenwood kettle'); assert.match(lastTo(S, 4), /\(only 1 left\)/);
  await S.say(4, '3'); assert.match(lastTo(S, 4), /only 1 is left/); assert.equal(drafting(S, 4), true);
  await S.say(4, 'cancel');
  const A = 5, B = 6;
  for (const k of [A, B]) await S.say(k, 'I want to buy the kenwood kettle');
  for (const k of [A, B]) await S.say(k, '1');
  for (const k of [A, B]) await S.say(k, 'ok');
  for (const k of [A, B]) await S.say(k, 'Lekki Phase 1');
  const first = await S.say(A, 'yes'); assert.deepEqual(first.map((x) => x.reason), ['order-confirmed']);
  const second = await S.say(B, 'yes'); assert.deepEqual([second[0].kind, second[0].reason], ['handoff', 'order-soldout']);
  assert.match(lastTo(S, B), /just sold out/);
  assert.equal((await orders.listOrders(S.ctx, {})).length, 1, 'only one order exists');
  const k = await getProduct(S.ctx, S.kettle.id); assert.deepEqual([k.stock, k.status], [0, 'soldout']);
  assert.equal(ownerMsgs(S).filter((t) => /is now sold out/.test(t)).length, 1, 'one sold-out notice');
  assert.equal((await listLeads(S.ctx)).filter((l) => l.kind === 'order').length, 1, 'the customer who lost the race is a lead for the owner');
  ok('assistant order flow: quantity above stock is refused; two customers confirming the last unit → one order, the other told it just sold out + a lead, one sold-out notice');
}
{ // 9: already sold out
  const S = await shopD(); await saveProduct(S.ctx, { ...S.kettle, status: 'soldout' });
  const o = await S.say(7, 'I want to buy the kenwood kettle'); assert.deepEqual([o[0].kind, o[0].reason], ['handoff', 'order-soldout']);
  assert.match(lastTo(S, 7), /sold out right now/); assert.equal(drafting(S, 7), false);
  assert.deepEqual((await listLeads(S.ctx)).map((l) => l.kind), ['order']);
  ok('assistant order flow: an item that is already sold out is politely refused and becomes an order lead');
}
{ // 10: a public group never gets the wizard
  const S = await shopD(); aiCalls.length = 0;
  up(S.sock, [msg({ chat: 'CUST@g.us', from: S.cust(8), text: undefined, extra: { extendedTextMessage: { text: 'I want to buy', contextInfo: { stanzaId: 'GMSG1', remoteJid: 'CUST@g.us' } } } })]); await sleep(60);
  const o = await S.run(); assert.deepEqual([o[0].kind, o[0].reason], ['handoff', 'order-intent']);
  const sent = S.sock.sent.filter((x) => x.jid === 'CUST@g.us'); assert.equal(sent.length, 1);
  assert.equal(sent[0].content.text, `Great choice! 🎉 Please message us directly to place your order: https://wa.me/${S.number}`);
  assert.equal(oc.hasActiveOrder(S.ctx, 'CUST@g.us', S.cust(8).split('@')[0]), false); assert.equal((await listLeads(S.ctx)).length, 1); assert.equal(aiCalls.length, 0);
  assert.ok(!sent.some((x) => /name|address|quantity/i.test(x.content.text)), 'no names or addresses are asked for in public');
  ok('assistant order flow: a customer quoting a post in a group is sent to a private chat (wa.me link), never asked for name/address in public; a lead is created');
}
{ // 11: two unusable answers hand over
  const S = await shopD(); await S.say(9, 'I want to buy the kenwood kettle');
  let o = await S.say(9, 'banana'); assert.deepEqual(o.map((x) => [x.kind, x.reason]), [['reply', 'order-step']]); assert.equal(drafting(S, 9), true, 'one bad answer: ask again');
  o = await S.say(9, 'apple'); assert.deepEqual([o[0].kind, o[0].reason], ['handoff', 'order-handoff']);
  assert.match(lastTo(S, 9), /asked the owner to continue with you personally/); assert.equal(drafting(S, 9), false); assert.deepEqual((await listLeads(S.ctx)).map((l) => l.kind), ['order']);
  ok('assistant order flow: one unusable answer is asked again, two hand the customer to the owner with a lead');
}
{ // 12: the owner types in the chat
  const S = await shopD(); await S.say(10, 'I want to buy the kenwood kettle'); await S.say(10, '2');
  assert.equal(drafting(S, 10), true);
  up(S.sock, [msg({ chat: S.cust(10), fromMe: true, text: 'Hi Amaka, I will take it from here' })]); await sleep(60);
  assert.equal(drafting(S, 10), false, 'the owner took over: the half-finished order is dropped');
  const before = custMsgs(S, 10).length; S.dm(10, 'ok'); await sleep(60); await S.run(); assert.equal(custMsgs(S, 10).length, before, 'and the assistant stays quiet in that chat');
  ok('assistant order flow: when the owner types in the chat, the draft is dropped and the assistant steps back');
}
{ // 13: .ai test
  const S = await shopD(); aiCalls.length = 0;
  up(S.sock, [msg({ chat: S.own, fromMe: true, text: '.ai test I want to buy the kenwood kettle' })]);
  await must(() => ownerMsgs(S).some((t) => /\(test\) I would start taking an order for Kenwood electric kettle/.test(t)));
  assert.match(ownerMsgs(S).at(-1), /Decision: reply/); assert.equal((await orders.listOrders(S.ctx, {})).length, 0); assert.equal((await listLeads(S.ctx)).length, 0); assert.equal(oc.hasActiveOrder(S.ctx, S.own, 'test'), false); assert.equal(aiCalls.length, 0);
  ok('.ai test: shows that it would start an order, but creates no draft, order or lead');
}
{ // 14: "away" mode: the first message waits, later steps are quick
  const S = await shopD({ aiMode: 'away' });
  S.dm(11, 'I want to buy the kenwood kettle'); await sleep(60);
  assert.deepEqual(await S.run(Date.now() + 5_000), [], 'away: the first message waits for the owner');
  assert.deepEqual((await S.run(Date.now() + 95_000)).map((x) => x.reason), ['order-started']);
  S.dm(11, '2'); await sleep(60);
  assert.deepEqual((await S.run(Date.now() + 5_000)).map((x) => x.reason), ['order-step'], 'mid-order answers come within seconds');
  ok('assistant order flow, away mode: the first message waits for the owner; the following steps are answered within seconds');
}
{ // 15: ordering switched off → the owner takes over (the old behaviour)
  const S = await shopD({ aiTakeOrders: false }); aiCalls.length = 0;
  const o = await S.say(12, 'I want to buy the kenwood kettle'); assert.deepEqual([o[0].kind, o[0].reason], ['handoff', 'order-intent']); assert.equal(drafting(S, 12), false); assert.equal(aiCalls.length, 0);
  ok('assistant order flow: with "Take orders" off, an order request is handed to the owner as a lead');
}

{ // 16: who the assistant talks to (a personal number is also a shop number)
  const S = await shopD(); aiCalls.length = 0; let k = 20;
  const sentTo = (jid) => S.sock.sent.filter((x) => x.jid === jid).length;
  // (a) Channels and broadcast lists are not customers, whatever they say
  for (const chat of ['120363181805285218@newsletter', '2348012345678@broadcast']) {
    up(S.sock, [msg({ chat, from: undefined, text: 'how much is the kettle? In the blue corner at Selhurst Park' })]); await sleep(60);
    assert.deepEqual(await S.run(), [], `${chat}: not a person, nothing is answered or queued`); assert.equal(sentTo(chat), 0);
  }
  assert.equal((await listLeads(S.ctx)).length, 0); assert.equal(aiCalls.length, 0);
  // (b) friends and family (and anything not about the shop) are left alone: no reply, no lead, no notice, no model call
  const personal = ['Tried calling you back but it’s not connecting', 'Good morning dear', 'Ah', '🌝🌝', 'call me when you are free', 'Did you eat?', 'Where are you?', 'I need you to send me the money', 'Hello', 'are you coming tonight'];
  const before = S.sock.sent.length;
  for (const t of personal) { const o = await S.say(++k, t); assert.ok(o.every((x) => x.kind === 'skip'), `${t}: ${JSON.stringify(o)}`); }
  assert.equal(S.sock.sent.length, before, 'nothing at all was sent'); assert.equal((await listLeads(S.ctx)).length, 0); assert.equal(aiCalls.length, 0);
  // (c) real customers are answered
  const shop = ['how much is the kettle?', 'is it still available', 'do you deliver to Ikeja?', 'una get iphone 13', 'wetin be the price', 'I saw your post', 'is it original', 'last price?', 'what is your location'];
  for (const t of shop) { const o = await S.say(++k, t); assert.ok(o.length === 1 && o[0].kind !== 'skip', `${t}: ${JSON.stringify(o)}`); }
  const o2 = await S.say(++k, 'Hello, can I speak to the owner'); assert.equal(o2[0].reason, 'asked-for-human');
  // (d) a LID chat is a person too
  const lid = '189733220851837@lid'; up(S.sock, [msg({ chat: lid, from: undefined, text: 'how much is the kettle?' })]); await sleep(60); const ol = await S.run(); assert.deepEqual(ol.map((x) => x.reason), ['answered']); assert.equal(sentTo(lid), 1);
  // (e) once a conversation is under way, follow-ups with no shop words are continued; a photo mid-conversation goes to you
  const c1 = ++k; await S.say(c1, 'how much is the kettle?'); const f = await S.say(c1, 'ok send me the details'); assert.ok(f.length === 1 && f[0].kind !== 'skip', JSON.stringify(f));
  const c2 = ++k; await S.say(c2, 'how much is the kettle?'); S.dm(c2, '', { extra: { imageMessage: { mimetype: 'image/jpeg' } } }); await sleep(60); const m2 = await S.run(); assert.equal(m2[0].reason, 'media');
  // (f) a bare photo as the very first message from a stranger is ignored (it could be a friend's); "everyone" mode answers it
  const c3 = ++k; S.dm(c3, '', { extra: { imageMessage: { mimetype: 'image/jpeg' } } }); await sleep(60); assert.deepEqual((await S.run()).map((x) => [x.kind, x.reason]), [['skip', 'not-shop-related']]);
  // (g) the owner's switch: "Everyone"
  await updateSettings(S.ctx, { aiAudience: 'everyone' }); const ev = await S.say(++k, 'Good morning dear'); assert.ok(ev.length === 1 && ev[0].kind !== 'skip', 'everyone mode answers it as before');
  await updateSettings(S.ctx, { aiAudience: 'shop' });
  // (h) .ai test explains the decision
  up(S.sock, [msg({ chat: S.own, fromMe: true, text: '.ai test Good morning dear' })]); await must(() => ownerMsgs(S).some((t) => /Decision: skip/.test(t))); assert.match(ownerMsgs(S).at(-1), /\(no reply: not-shop-related\)/);
  ok('who the assistant talks to: Channels/broadcast lists are never customers; personal messages (calling back, good morning, "where are you") get no reply, lead or notice; shop questions, pidgin and LID chats are answered; follow-ups continue; a first bare photo is ignored; "Everyone" restores the old behaviour; .ai test explains');
}
{ // 17: the AI screen toggle
  const S = await shopD(); assert.equal((await getSettings(S.ctx)).aiAudience, 'shop', 'the default protects personal chats');
  S.say2 = (t) => up(S.sock, [msg({ chat: S.own, fromMe: true, text: t })]);
  S.say2('.menu'); await must(() => /Acme Home/.test(ownerMsgs(S).at(-1) ?? ''));
  const pick = async (re, expect) => { const hit = [...ownerMsgs(S).at(-1).matchAll(/^((?:[0-9]\uFE0F?\u20E3)+)  \*(.+)\*$/gmu)].map((x) => [Number([...x[1].matchAll(/([0-9])\uFE0F?\u20E3/gu)].map((d) => d[1]).join('')), x[2]]).find(([, l]) => re.test(l)); assert.ok(hit, String(re)); const n = ownerMsgs(S).length; S.say2(String(hit[0])); await must(() => ownerMsgs(S).length > n && expect.test(ownerMsgs(S).at(-1))); };
  await pick(/AI customer care/, /Answers: private chats about your shop/); await pick(/Answers: Shop questions only/, /answer anyone who writes to you/);
  assert.equal((await getSettings(S.ctx)).aiAudience, 'everyone'); await pick(/Answers: Everyone/, /only with people asking about your shop/); assert.equal((await getSettings(S.ctx)).aiAudience, 'shop');
  ok('AI customer care screen: "Answers: Shop questions only / Everyone" toggles the setting');
}

{ // 18: the AI providers survive retired models (Groq llama-3.3-70b and Gemini 2.5-flash were shut down in 2026)
  const res = (status, body) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
  const retired = { error: { message: 'The model has been decommissioned and is no longer supported.', code: 'model_decommissioned' } };
  const mkFetch = (rules, calls) => async (url, init) => { const body = JSON.parse(init.body); const model = body.model ?? url.match(/models\/([^:]+):/)?.[1]; calls.push({ url, model, body, init }); const r = rules(url, model); return r; };
  const ok200 = (t) => res(200, { choices: [{ message: { content: t } }] });
  const req = { system: 'SYS', messages: [{ role: 'user', content: 'hi' }] };
  // Groq: the first default model is gone, the second works, and the working one is remembered
  let calls = [];
  const g = aiMod.makeAiClient({ env: { GROQ_API_KEY: '"gsk_abc"\n' }, fetchImpl: mkFetch((u, m) => (m === 'openai/gpt-oss-120b' ? res(404, retired) : ok200(`answered by ${m}`)), calls) });
  assert.equal(await g.complete(req), 'answered by openai/gpt-oss-20b'); assert.deepEqual(calls.map((c) => c.model), ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
  assert.equal(calls[0].init.headers.authorization, 'Bearer gsk_abc', 'quotes and the newline pasted around a key are removed');
  assert.equal(calls[0].body.reasoning_effort, 'low'); assert.ok(calls[0].body.max_tokens >= 1024, 'reasoning models get room to think and still answer');
  calls.length = 0; await g.complete(req); assert.deepEqual(calls.map((c) => c.model), ['openai/gpt-oss-20b'], 'the model that worked is tried first next time');
  // a model the owner names is the only one used
  calls = []; const named = aiMod.makeAiClient({ env: { GROQ_API_KEY: 'k', GROQ_MODEL: ' my/model ' }, fetchImpl: mkFetch(() => res(404, retired), calls) });
  await assert.rejects(named.complete(req), (e) => e instanceof aiMod.AiUnavailableError && /404/.test(e.message) && /my\/model/.test(e.message)); assert.deepEqual(calls.map((c) => c.model), ['my/model']);
  // the retired names the old .env.example suggested are ignored even if someone set them
  calls = []; await aiMod.makeAiClient({ env: { GROQ_API_KEY: 'k', GROQ_MODEL: 'llama-3.3-70b-versatile' }, fetchImpl: mkFetch(() => ok200('fine'), calls) }).complete(req);
  assert.deepEqual(calls.map((c) => c.model), ['openai/gpt-oss-120b'], 'a retired GROQ_MODEL left over in the environment does not break AI');
  // a plain model keeps the small token limit and gets no reasoning setting
  calls = []; await aiMod.makeAiClient({ env: { GROQ_API_KEY: 'k', GROQ_MODEL: 'llama-x' }, fetchImpl: mkFetch(() => ok200('x'), calls) }).complete({ ...req, maxTokens: 200 });
  assert.equal(calls[0].body.max_tokens, 200); assert.equal(calls[0].body.reasoning_effort, undefined);
  // Gemini: the default is the "latest" alias and is NOT sent the 2.5-only thinking setting; naming a 2.5 model restores it; GOOGLE_API_KEY works
  const gem = (t) => res(200, { candidates: [{ content: { parts: [{ text: t }] } }] });
  calls = []; const ge = aiMod.makeAiClient({ env: { GOOGLE_API_KEY: ' gk ' }, fetchImpl: mkFetch(() => gem('hello'), calls) });
  assert.equal(await ge.complete(req), 'hello'); assert.ok(calls[0].url.includes('/models/gemini-flash-latest:generateContent?key=gk')); assert.equal(calls[0].body.generationConfig.thinkingConfig, undefined); assert.equal(calls[0].body.generationConfig.maxOutputTokens, 1024);
  calls = []; await aiMod.makeAiClient({ env: { GEMINI_API_KEY: 'k', GEMINI_MODEL: 'gemini-2.5-flash' }, fetchImpl: mkFetch(() => gem('x'), calls) }).complete(req);
  assert.deepEqual(calls[0].body.generationConfig.thinkingConfig, { thinkingBudget: 0 }); assert.equal(calls[0].body.generationConfig.maxOutputTokens, 300);
  calls = []; const fall = aiMod.makeAiClient({ env: { GEMINI_API_KEY: 'k' }, fetchImpl: mkFetch((u, m) => (m === 'gemini-flash-latest' ? res(404, { error: { message: 'models/gemini-flash-latest is not found' } }) : gem('second model')), calls) });
  assert.equal(await fall.complete(req), 'second model'); assert.deepEqual(calls.map((c) => c.model), ['gemini-flash-latest', 'gemini-3.8-flash']);
  // quoted values for the custom endpoint too; no keys at all is "unavailable"
  assert.equal(aiMod.makeAiClient({ env: { GROQ_API_KEY: '  ', GEMINI_API_KEY: '""' }, fetchImpl: mkFetch(() => ok200('x'), []) }).providers, 0, 'blank or empty-quote values count as no key');
  // probe: every model of every provider, never throws, with the provider's own words
  calls = []; const pr = aiMod.makeAiClient({ env: { GROQ_API_KEY: 'k', GEMINI_API_KEY: 'k' }, fetchImpl: mkFetch((u, m) => (u.includes('groq') ? (m === 'openai/gpt-oss-120b' ? res(404, retired) : ok200('OK')) : res(403, { error: { message: 'API key not valid' } })), calls) });
  const rs = await pr.probe(); assert.deepEqual(rs.map((r) => [r.provider, r.model, r.ok]), [['groq', 'openai/gpt-oss-120b', false], ['groq', 'openai/gpt-oss-20b', true], ['gemini', 'gemini-flash-latest', false], ['gemini', 'gemini-3.8-flash', false], ['gemini', 'gemini-3.5-flash', false]]);
  assert.match(rs[0].detail, /HTTP 404.*decommissioned/); assert.match(rs[2].detail, /HTTP 403.*API key not valid/); assert.equal(rs[1].detail, 'OK');
  // .ai check in the owner's chat
  const S = await shopD({ aiMode: 'off' }); aiMod.setAiClient(pr);
  up(S.sock, [msg({ chat: S.own, fromMe: true, text: '.ai check' })]); await must(() => ownerMsgs(S).some((t) => /^\*AI check\*/.test(t)));
  const out = ownerMsgs(S).find((t) => /^\*AI check\*/.test(t));
  for (const part of ['❌ groq · openai/gpt-oss-120b', '✅ groq · openai/gpt-oss-20b', '❌ gemini · gemini-flash-latest', 'At least one model works', '401/403 = the key was rejected', '400/404 = that model isn’t available any more']) assert.ok(out.includes(part), part);
  const dead = aiMod.makeAiClient({ env: { GROQ_API_KEY: 'k' }, fetchImpl: mkFetch(() => res(404, retired), []) }); aiMod.setAiClient(dead);
  await sleep(1000); up(S.sock, [msg({ chat: S.own, fromMe: true, text: '.ai check' })]); await must(() => ownerMsgs(S).filter((t) => /^\*AI check\*/.test(t)).length === 2);
  assert.match(ownerMsgs(S).filter((t) => /^\*AI check\*/.test(t))[1], /Nothing worked.*let me confirm with the owner/s);
  const none = aiMod.makeAiClient({ env: {}, fetchImpl: mkFetch(() => ok200('x'), []) }); aiMod.setAiClient(none);
  await sleep(1000); up(S.sock, [msg({ chat: S.own, fromMe: true, text: '.ai check' })]); await must(() => ownerMsgs(S).some((t) => /No AI key is set on this server/.test(t)));
  aiMod.setAiClient(fakeAi);
  ok('AI providers: retired models are skipped (Groq gpt-oss-120b → 20b, Gemini latest → 3.8-flash → 3.5-flash) and the working one remembered; pasted quotes/newlines stripped; reasoning models get room; Gemini 3.x not sent the 2.5-only setting; named models respected; .ai check reports each model with the provider’s own error and a plain-words hint');
}

// ═══ KI-07: a dearer vendor item never sells for less than a cheaper one ═══════════════════
{
  const sweep = (rules, from, to, step) => { let prev = 0, worst = null; for (let c = from; c <= to; c += step) { const p = pe.resalePrice(c, rules); if (p < prev) worst ??= [c, p, prev]; prev = Math.max(prev, p); } return worst; };
  assert.equal(sweep(rounded, 500, 60_000, 10), null, 'the client’s table, rounded: no dearer item sells below a cheaper one');
  assert.equal(sweep(bands, 500, 60_000, 10), null, 'the client’s table, not rounded');
  const dropping = { ...pe.DEFAULT_RULES, tiers: tt.parseTierText('1000-5000 add 3000\n5001-10000 add 1500\n10001 upward 10%').tiers, roundingStep: 100 };
  assert.equal(sweep(dropping, 500, 40_000, 10), null, 'exact-profit bands whose profit shrinks are held level too');
  // the quirk's own numbers
  assert.deepEqual([7000, 7050, 7100, 7280, 7400].map((c) => pe.resalePrice(c, rounded)), [9100, 9100, 9100, 9100, 9300], 'level at the edge’s price until 25% has caught up, then it follows the table');
  assert.equal(pe.bandPrice(7050, rounded), 8900, 'the unadjusted band price is still available');
  // costs the bands already price sensibly are untouched
  assert.deepEqual([1000, 5000, 12100, 20000, 50000].map((c) => pe.resalePrice(c, bands)), [1300, 6500, 15004, 24200, 60500]);
  ok('KI-07: a dearer item never sells for less than a cheaper one (client table rounded and not, shrinking exact-profit bands); only the dip just above a band edge changes');
}
console.log(`\n${passed} stage-6 checks passed`);
process.exit(0);
