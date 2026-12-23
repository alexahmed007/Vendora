// Stage 8b: several items in one order: the pure conversation, and end to end through the assistant.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';

for (const v of ['MONGO_URL', 'POSTGRES_URL', 'MYSQL_URL', 'DB_URL']) {
  if (process.env[v]) { console.error(`Refusing to run: ${v} is set. Unset all database env vars.`); process.exit(1); }
}
process.env.DOTENV_CONFIG_PATH = '/nonexistent.env';
rmSync('./data', { recursive: true, force: true });
Object.assign(process.env, { ADMIN_NUMBER: '2348012345678', COMMAND_COOLDOWN_MS: '1', TIMEZONE: 'Africa/Lagos', AI_SETTINGS_CACHE_MS: '0', AI_GROUP_PER_10_MIN: '6' });

const of = await import('../dist/lib/orderFlow.js');
const orders = await import('../dist/core/orders.js');
const oc = await import('../dist/core/orderChat.js');
const { saveProduct, getProduct } = await import('../dist/core/catalog.js');
const { addVendor } = await import('../dist/core/vendors.js');
const { addTarget } = await import('../dist/core/targets.js');
const { recordSent } = await import('../dist/core/queue.js');
const { updateSettings } = await import('../dist/core/settings.js');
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
let passed = 0; const ok = (n) => { passed++; console.log('  ✓', n); };

// ═══ A. the conversation, pure ═══════════════════════════════════════════════
const env = { pushName: 'Amaka', deliveryFee: 2000, symbol: '₦' };
const kettle = { productId: 'k', title: 'Kenwood electric kettle', unitPrice: 9600, stock: 5, soldOut: false };
const blender = { productId: 'b', title: 'Oster blender', unitPrice: 7200, stock: 1, soldOut: false };
const fryer = { productId: 'f', title: 'Air fryer 4L', unitPrice: 31000, stock: null, soldOut: false };
const sold = { productId: 's', title: 'Old toaster', unitPrice: 3000, stock: 0, soldOut: true };
const noPrice = { productId: 'n', title: 'Mystery box', unitPrice: null, stock: null, soldOut: false };
const upToSummary = () => { let r = of.startDraft(kettle, 'buy 2', env); r = of.advanceDraft(r.draft, 'ok', env); r = of.advanceDraft(r.draft, '12 Allen Avenue, Ikeja', env); assert.equal(r.draft.step, 'confirm'); return r; };
const total = (r) => /\*Total: (₦[\d,]+)\*/.exec(r.reply)[1];
{
  let r = upToSummary();
  assert.match(r.reply, /Reply \*yes\* to confirm, \*add\* to add another item, or \*cancel\*\./);
  // "add" with no item: ask which
  let a = of.advanceDraft(r.draft, 'add', env); assert.equal(a.draft.step, 'additem'); assert.match(a.reply, /^Which item would you like to add\?/);
  // "no" there keeps the order (it must NOT cancel everything), and "cancel" does cancel
  const keep = of.advanceDraft(a.draft, 'no', env); assert.equal(keep.event, 'asked'); assert.equal(keep.draft.step, 'confirm'); assert.match(keep.reply, /^Okay 👍\n🧾 \*Order summary\*/);
  assert.equal(of.advanceDraft(a.draft, 'cancel', env).event, 'cancelled');
  // naming an item: ask how many, then the summary comes back with both lines, no name/address questions again
  a = of.advanceDraft(a.draft, 'the oster blender', env, blender); assert.equal(a.draft.step, 'qty'); assert.match(a.reply, /^Sure! \*Oster blender\* is ₦7,200\. \(only 1 left\)\nHow many would you like\? Send a number, or \*no\* to leave it out\./);
  a = of.advanceDraft(a.draft, '1', env); assert.equal(a.draft.step, 'confirm'); assert.match(a.reply, /^Added 1 × Oster blender\.\n🧾 \*Order summary\*\n2 × Kenwood electric kettle — ₦19,200\n1 × Oster blender — ₦7,200\nDelivery: ₦2,000\n\*Total: ₦28,400\*\nName: Amaka\nAddress: 12 Allen Avenue, Ikeja/);
  assert.deepEqual(of.linesOf(a.draft).map((l) => [l.title, l.qty]), [['Kenwood electric kettle', 2], ['Oster blender', 1]]);
  // a number given along with the item is used straight away; unlimited stock; "and a …" works without the word add
  let b = of.advanceDraft(upToSummary().draft, 'also 2 air fryers', env, fryer); assert.match(b.reply, /^Added 2 × Air fryer 4L\./); assert.equal(total(b), '₦93,200'.replace('93,200', String(19200 + 62000 + 2000).replace(/\B(?=(\d{3})+(?!\d))/g, ',')));
  b = of.advanceDraft(upToSummary().draft, 'and the air fryer', env, fryer); assert.equal(b.draft.step, 'qty', 'no number given: asked');
  // naming another item at the summary is enough; naming one already in the order is not an add (it falls to the summary reminder)
  assert.equal(of.advanceDraft(upToSummary().draft, 'the air fryer', env, fryer).draft.step, 'qty');
  const same = of.advanceDraft(upToSummary().draft, 'the kettle', env, kettle); assert.equal(same.event, 'asked'); assert.match(same.reply, /^🧾 \*Order summary\*/); assert.equal(of.linesOf(same.draft).length, 1);
  // the same item again with "add": merged into one line, stock respected (5 in stock, 2 in the order)
  let m = of.advanceDraft(upToSummary().draft, 'add 2 more', env, kettle); assert.equal(of.linesOf(m.draft).length, 1); assert.equal(m.draft.qty, 4); assert.match(m.reply, /^Added 2 × Kenwood electric kettle\.\n🧾 \*Order summary\*\n4 × Kenwood electric kettle — ₦38,400/);
  m = of.advanceDraft(upToSummary().draft, 'add 4 more', env, kettle); assert.match(m.reply, /^Sorry, only 3 more are left\. Reply with 3 or less, or \*no\* to leave it out\./); assert.equal(m.draft.step, 'qty');
  m = of.advanceDraft(m.draft, '3', env); assert.equal(m.draft.qty, 5);
  const full = of.advanceDraft(of.advanceDraft(upToSummary().draft, 'add 3', env, kettle).draft, 'add 1 more', env, kettle); assert.match(full.reply, /^All 5 of the Kenwood electric kettle are already in your order\./);
  // things that cannot be added
  assert.match(of.advanceDraft(upToSummary().draft, 'add the toaster', env, sold).reply, /^Sorry, the Old toaster is sold out right now 🙏\n🧾 \*Order summary\*/);
  assert.match(of.advanceDraft(upToSummary().draft, 'add the mystery box', env, noPrice).reply, /^I can’t add the Mystery box myself, so the owner will help with that one 🙏\n🧾/);
  const tooMany = (n) => { let d = upToSummary().draft; for (let i = 0; i < n; i++) d = of.advanceDraft(d, 'add 1', env, { productId: `p${i}`, title: `Item ${i}`, unitPrice: 1000, stock: null, soldOut: false }).draft; return d; };
  const five = tooMany(4); assert.equal(of.linesOf(five).length, 5); assert.match(of.summaryText(five, env), /Reply \*yes\* to confirm, or \*cancel\*\.$/, 'no "add" hint once the order is full');
  assert.match(of.advanceDraft(five, 'add one more', env, { productId: 'z', title: 'One more', unitPrice: 1000, stock: null, soldOut: false }).reply, /^That is the most I can take in one order \(5 items\), so the owner can add the rest\./);
  // leaving an extra out, and failing to answer, never lose the order
  const q1 = of.advanceDraft(upToSummary().draft, 'add the blender', env, blender); assert.equal(q1.draft.step, 'qty');
  assert.match(of.advanceDraft(q1.draft, 'cancel', env).reply, /^No problem, I left that one out\.\n🧾 \*Order summary\*\n2 × Kenwood electric kettle/); assert.equal(of.advanceDraft(q1.draft, 'no', env).draft.step, 'confirm');
  const s1 = of.advanceDraft(q1.draft, 'banana', env); assert.equal(s1.event, 'asked'); assert.match(s1.reply, /Please send just a number, like \*2\*, or \*no\* to leave it out\./);
  const s2 = of.advanceDraft(s1.draft, 'apple', env); assert.equal(s2.draft.step, 'confirm'); assert.match(s2.reply, /I couldn’t understand the quantity, so I left that one out/);
  const t1 = of.advanceDraft(of.advanceDraft(upToSummary().draft, 'add', env).draft, 'umm what', env); assert.equal(t1.draft.step, 'additem'); assert.match(t1.reply, /I couldn’t find that item/);
  const t2 = of.advanceDraft(t1.draft, 'hmm', env); assert.equal(t2.draft.step, 'confirm'); assert.match(t2.reply, /the owner can add the rest/);
  assert.equal(of.advanceDraft(upToSummary().draft, 'cancel', env).event, 'cancelled'); assert.equal(of.advanceDraft(upToSummary().draft, 'yes', env).event, 'confirmed');
  assert.match(of.nudgeText(a.draft), /^↩️ Still want to complete your order\? Reply with \*yes\* to confirm, or \*cancel\*\.$/); assert.match(of.nudgeText({ ...upToSummary().draft, step: 'additem' }), /the name of the item to add \(or \*no\*\)/); assert.match(of.nudgeText({ ...upToSummary().draft, step: 'address' }), /^↩️ Still want to order the Kenwood electric kettle\?/);
  // stock shortage while confirming
  const two = of.advanceDraft(of.advanceDraft(upToSummary().draft, 'add the blender 1', env, blender).draft, 'x', env).draft;
  assert.equal(of.shortage(two, 'b', 0, env).draft.step, 'confirm'); assert.match(of.shortage(two, 'b', 0, env).reply, /^Sorry, the Oster blender just sold out 🙏 Here is your order without it:\n🧾 \*Order summary\*\n2 × Kenwood electric kettle/);
  const re = of.shortage({ ...upToSummary().draft, extra: [{ productId: 'f', title: 'Air fryer 4L', unitPrice: 31000, stock: 3, qty: 3 }] }, 'f', 2, env); assert.equal(re.draft.step, 'qty'); assert.match(re.reply, /only 2 of the Air fryer 4L are left now\. Reply with 2 or less, or \*no\* to leave it out/); assert.equal(of.linesOf(re.draft).length, 1, 'that line is set aside until they answer');
  assert.equal(of.shortage(upToSummary().draft, 'k', 0, env), null, 'a one-item order with nothing left has nothing to continue with');
  assert.equal(of.shortage(upToSummary().draft, 'k', 3, env).draft.step, 'qty', 'a one-item order: asks the quantity again, as before');
  ok('multi-item conversation: add by word or by naming an item, quantity per item, merge with an item already in the order, stock respected, the 5-item limit, "no" keeps the order while "cancel" ends it, and failing to answer never loses the order');
}

// ═══ B. end to end through the assistant ═════════════════════════════════════
function fakeSock(userId) {
  const em = new EventEmitter();
  const sock = { ev: { on: (e, f) => em.on(e, f), off: (e, f) => em.off(e, f), emit: (e, p) => em.emit(e, p), removeAllListeners: () => em.removeAllListeners() }, user: { id: userId }, sent: [],
    async sendMessage(jid, content, opts) { const key = { id: `OUT${sock.sent.length + 1}`, remoteJid: jid, fromMe: true }; sock.sent.push({ jid, content, opts, key }); return { key, message: content }; } };
  return sock;
}
let seq = 0;
const msg = ({ chat, text }) => ({ key: { id: `M${++seq}`, remoteJid: chat, fromMe: false }, message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'Amaka' });
const up = (sock, messages) => sock.ev.emit('messages.upsert', { messages, type: 'notify' });
const aiCalls = []; aiMod.setAiClient({ providers: 1, async complete(req) { aiCalls.push(req); return 'Yes, it comes in white as well. 😊'; } });
const fakeSessions = { start: async () => ({}), stop: async () => {}, halt: async () => {}, get: () => undefined, list: () => [] };
let shopN = 0, pid = 0;
const prod = (over = {}) => ({ id: `m${++pid}`, vendorChatId: 'VG@g.us', vendorName: 'Shoe Plug', sender: '1', createdAt: Date.now() - pid, updatedAt: Date.now(), status: 'posted', media: [], hashes: [`MH${pid}`], rawCaption: 'Kenwood electric kettle 8,000', parsed: [], cost: 8000, manualPrice: null, needsReview: false, reposts: 0, priceHistory: [], sourceMessageIds: [`mm${pid}`], ...over });
async function shop(blenderStock = 3) {
  const n = ++shopN; const number = `23480900${String(n).padStart(5, '0')}`; const sock = fakeSock(`${number}:1@s.whatsapp.net`);
  const ctx = new TenantContext({ id: `multi${n}`, number, status: 'active', plan: 't', expiresAt: null, createdAt: 0, sudo: [] }); ctx.attach(sock); ctx.markOnline();
  const host = new PluginHost({ sessions: fakeSessions }); [corePlugin, menuPlugin, { ...businessPlugin, schedules: [] }, { ...aic.default, schedules: [] }].forEach((p) => host.register(p)); host.onSocket(ctx, sock); bs.registerPromptListener(sock);
  await updateSettings(ctx, { markupPercent: 20, roundingStep: 100, hoursStart: 0, hoursEnd: 0, aiMode: 'always', aiTakeOrders: true, deliveryFee: 2000, paymentInfo: 'GTBank 0123456789 Acme Home' });
  const kettleP = prod({ stock: 5 }), blenderP = prod({ rawCaption: 'Oster blender 6,000', cost: 6000, stock: blenderStock }), tableP = prod({ rawCaption: 'laptop table with drawer 8,000', stock: null });
  for (const p of [kettleP, blenderP, tableP]) await saveProduct(ctx, p);
  await addVendor(ctx, 'VG@g.us', 'Shoe Plug'); await addTarget(ctx, 'CUST@g.us', 'Buyers'); await recordSent(ctx, kettleP.id, 'CUST@g.us', ['GMSG1']);
  const own = `${number}@s.whatsapp.net`; const cust = (k) => `23470600${String(k).padStart(5, '0')}@s.whatsapp.net`;
  const say = async (k, text) => { up(sock, [msg({ chat: cust(k), text })]); await sleep(60); return aic.sweep(ctx, { ai: { providers: 1, async complete(req) { aiCalls.push(req); return 'ok'; } }, now: Date.now() + 5_000, sleep: async () => {} }); };
  return { sock, ctx, own, cust, say, kettleP, blenderP, tableP, lastTo: (k) => sock.sent.filter((x) => x.jid === cust(k)).at(-1)?.content?.text ?? '', owner: () => sock.sent.filter((x) => x.jid === own).map((x) => x.content.text) };
}
{
  const S = await shop(); aiCalls.length = 0;
  await S.say(1, 'I want to buy the kenwood kettle'); await S.say(1, '2'); await S.say(1, 'ok'); await S.say(1, '12 Allen Avenue, Ikeja');
  assert.match(S.lastTo(1), /add\* to add another item/);
  let o = await S.say(1, 'add'); assert.deepEqual(o.map((x) => x.reason), ['order-step']); assert.match(S.lastTo(1), /^Which item would you like to add\?/);
  o = await S.say(1, 'the oster blender'); assert.match(S.lastTo(1), /^Sure! \*Oster blender\* is ₦7,200\. \(only 3 left\)\nHow many would you like\?/, `got: ${S.lastTo(1)}`);
  o = await S.say(1, '2'); assert.match(S.lastTo(1), /^Added 2 × Oster blender\.\n🧾 \*Order summary\*\n2 × Kenwood electric kettle — ₦19,200\n2 × Oster blender — ₦14,400\nDelivery: ₦2,000\n\*Total: ₦35,600\*/);
  assert.equal((await orders.listOrders(S.ctx, {})).length, 0, 'nothing is saved before the final yes');
  o = await S.say(1, 'yes'); assert.deepEqual(o.map((x) => x.reason), ['order-confirmed']);
  assert.match(S.lastTo(1), /^✅ \*Order #1001 received!\*\n2 × Kenwood electric kettle, 2 × Oster blender · Total \*₦35,600\*\./);
  const [order] = await orders.listOrders(S.ctx, {}); assert.deepEqual(order.lines.map((l) => [l.title, l.qty, l.unitPrice]), [['Kenwood electric kettle', 2, 9600], ['Oster blender', 2, 7200]]); assert.deepEqual([order.subtotal, order.deliveryFee, order.total], [33600, 2000, 35600]);
  assert.equal((await getProduct(S.ctx, S.kettleP.id)).stock, 3); assert.equal((await getProduct(S.ctx, S.blenderP.id)).stock, 1, 'both items’ stock is reserved');
  const note = S.owner().find((t) => t.includes('🛒 *New order #1001*')); assert.match(note, /2 × Kenwood electric kettle, 2 × Oster blender · ₦33,600 \+ delivery ₦2,000 = \*₦35,600\*/);
  assert.equal(aiCalls.length, 0, 'the order flow never calls the model'); assert.equal((await listLeads(S.ctx)).length, 0);
  ok('end to end: kettle, then "add" → "the oster blender" → quantity → one order with both lines, both stocks reserved, the owner told, the model never called');
}
{ // naming a second item right at the summary, with no "add"; a side question is answered and the order resumes
  const S = await shop(); aiCalls.length = 0;
  await S.say(2, 'I want to buy the kenwood kettle'); await S.say(2, '1'); await S.say(2, 'Amaka Obi'); await S.say(2, '5 Marina Road, Lagos Island');
  await S.say(2, 'the laptop table'); assert.match(S.lastTo(2), /^Sure! \*laptop table with drawer\* is ₦9,600\./, S.lastTo(2));
  await S.say(2, '1'); assert.match(S.lastTo(2), /Added 1 × laptop table with drawer\.[\s\S]*Total: ₦21,200/);
  await S.say(2, 'yes'); const [o] = await orders.listOrders(S.ctx, {}); assert.equal(o.lines.length, 2); assert.equal((await getProduct(S.ctx, S.tableP.id)).stock, null, 'untracked stock stays untracked');
  ok('naming another item at the summary is enough to add it, and untracked stock stays untracked');
}
{ // stock disappears between the summary and "yes"
  const S = await shop(1); aiCalls.length = 0;
  await S.say(3, 'I want to buy the kenwood kettle'); await S.say(3, '1'); await S.say(3, 'ok'); await S.say(3, '9 Ozumba Road, Aba');
  await S.say(3, 'add the oster blender 1'); assert.match(S.lastTo(3), /Added 1 × Oster blender\./);
  // another customer buys the last blender first
  await orders.placeOrder(S.ctx, { customerId: 'x', customerName: 'X', phone: null, chatId: 'x@s.whatsapp.net', lines: [{ productId: S.blenderP.id, title: 'Oster blender', qty: 1, unitPrice: 7200 }], deliveryFee: 0, address: 'Pickup', source: 'manual' });
  let o = await S.say(3, 'yes'); assert.match(S.lastTo(3), /^Sorry, the Oster blender just sold out 🙏 Here is your order without it:\n🧾 \*Order summary\*\n1 × Kenwood electric kettle — ₦9,600/); assert.notEqual(o[0].reason, 'order-confirmed');
  assert.equal((await orders.listOrders(S.ctx, {})).length, 1, 'only the other customer’s order exists so far');
  o = await S.say(3, 'yes'); assert.deepEqual(o.map((x) => x.reason), ['order-confirmed']); const mine = (await orders.listOrders(S.ctx, {})).find((x) => x.customerName === 'Amaka'); assert.deepEqual(mine.lines.map((l) => l.title), ['Kenwood electric kettle']); assert.equal((await getProduct(S.ctx, S.kettleP.id)).stock, 4);
  ok('stock taken by someone else while confirming: the order carries on without that item, nothing is half-saved');
}
{ // partial: 3 asked, only 2 left by the time they confirm
  const S = await shop(3); aiCalls.length = 0;
  await S.say(4, 'I want to buy the kenwood kettle'); await S.say(4, '1'); await S.say(4, 'ok'); await S.say(4, '9 Ozumba Road, Aba'); await S.say(4, 'add the oster blender 3');
  await orders.placeOrder(S.ctx, { customerId: 'x', customerName: 'X', phone: null, chatId: 'x@s.whatsapp.net', lines: [{ productId: S.blenderP.id, title: 'Oster blender', qty: 1, unitPrice: 7200 }], deliveryFee: 0, address: 'Pickup', source: 'manual' });
  await S.say(4, 'yes'); assert.match(S.lastTo(4), /^Sorry, only 2 of the Oster blender are left now\. Reply with 2 or less, or \*no\* to leave it out\./);
  await S.say(4, '2'); assert.match(S.lastTo(4), /Added 2 × Oster blender\.\n🧾 \*Order summary\*\n1 × Kenwood electric kettle — ₦9,600\n2 × Oster blender — ₦14,400/);
  await S.say(4, 'yes'); const mine = (await orders.listOrders(S.ctx, {})).find((x) => x.customerName === 'Amaka'); assert.deepEqual(mine.lines.map((l) => [l.title, l.qty]), [['Kenwood electric kettle', 1], ['Oster blender', 2]]); assert.equal((await getProduct(S.ctx, S.blenderP.id)).stock, 0);
  ok('stock partly taken while confirming: the customer is asked again for that item only, then confirms');
}

console.log(`\n${passed} multi-item order checks passed`); process.exit(0);
