// Stage 8c: vendors who post to their Status or message the reseller directly (off by default, only people added by number).
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';

for (const v of ['MONGO_URL', 'POSTGRES_URL', 'MYSQL_URL', 'DB_URL']) {
  if (process.env[v]) { console.error(`Refusing to run: ${v} is set. Unset all database env vars.`); process.exit(1); }
}
process.env.DOTENV_CONFIG_PATH = '/nonexistent.env';
rmSync('./data', { recursive: true, force: true });
Object.assign(process.env, { ADMIN_NUMBER: '2348012345678', COMMAND_COOLDOWN_MS: '1', TIMEZONE: 'Africa/Lagos', AI_SETTINGS_CACHE_MS: '0', AI_GROUP_PER_10_MIN: '6' });

const V = await import('../dist/core/vendors.js');
const ingest = await import('../dist/plugins/ingest.js');
const { listProducts } = await import('../dist/core/catalog.js');
const { updateSettings, getSettings } = await import('../dist/core/settings.js');
const { addTarget } = await import('../dist/core/targets.js');
const { listJobs } = await import('../dist/core/queue.js');
const { PluginHost } = await import('../dist/core/pluginHost.js');
const { TenantContext } = await import('../dist/core/tenantContext.js');
const aiMod = await import('../dist/core/ai.js');
const bs = await import('../dist/ui/menuSession.js');
const aic = await import('../dist/plugins/aicare.js');
const corePlugin = (await import('../dist/plugins/core.js')).default;
const menuPlugin = (await import('../dist/plugins/menu.js')).default;

setInterval(() => {}, 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 2500) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (cond()) return true; await sleep(10); } return false; }
let LAST = () => '';
const must = async (cond, ms) => { if (!(await waitFor(cond, ms))) throw new Error(`timed out waiting for: ${cond.toString().slice(0, 150)}\n  last message: ${JSON.stringify(LAST().slice(0, 500))}`); };
let passed = 0; const ok = (n) => { passed++; console.log('  ✓', n); };

// ═══ A. phone numbers ════════════════════════════════════════════════════════
{
  assert.equal(V.normalizePhone('+234 803 123 4567'), '2348031234567'); assert.equal(V.normalizePhone('(234) 803-123-4567'), '2348031234567'); assert.equal(V.normalizePhone('2348031234567'), '2348031234567');
  for (const bad of ['08031234567', '0803 123 4567', '12345', '', 'abc', '234803123456789012', '+0234803123456']) assert.equal(V.normalizePhone(bad), null, bad);
  assert.equal(V.personKey('2348031234567'), 'p:2348031234567');
  ok('phone numbers: country code first, digits only, 8 to 15 digits, a leading 0 (local format) is refused');
}

// ═══ harness ═════════════════════════════════════════════════════════════════
const RES = '2348022222222'; const ME = `${RES}@s.whatsapp.net`; const VENDOR = '2349011111111';
function fakeSock() {
  const em = new EventEmitter();
  const sock = { ev: { on: (e, f) => em.on(e, f), off: (e, f) => em.off(e, f), emit: (e, p) => em.emit(e, p), removeAllListeners: () => em.removeAllListeners() }, user: { id: `${RES}:3@s.whatsapp.net` }, sent: [],
    async sendMessage(jid, content, opts) { const key = { id: `OUT${sock.sent.length + 1}`, remoteJid: jid, fromMe: true }; sock.sent.push({ jid, content, opts, key }); return { key, message: content }; } };
  return sock;
}
let seq = 0, tn = 0; const aiCalls = [];
const ai = { providers: 1, async complete(req) { aiCalls.push(req); return 'Hello! 😊'; } };
aiMod.setAiClient(ai);
const photo = (caption, sha, over = {}) => ({ imageMessage: { caption, mimetype: 'image/jpeg', fileSha256: sha, mediaKey: 'a2V5', directPath: `/p/${sha}`, url: `https://m/${sha}`, fileLength: 1000, ...over } });
const raw = (chat, content, { participant, fromMe = false, id } = {}) => ({ key: { id: id ?? `W${++seq}`, remoteJid: chat, fromMe, ...(participant ? { participant } : {}) }, message: content, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'Someone' });
async function shop() {
  const sock = fakeSock(); const n = ++tn;
  const ctx = new TenantContext({ id: `st${n}`, number: RES, status: 'active', plan: 't', expiresAt: null, createdAt: 0, sudo: [] }); ctx.attach(sock); ctx.markOnline();
  const host = new PluginHost({ sessions: { start: async () => ({}), stop: async () => {}, halt: async () => {}, get: () => undefined, list: () => [] } });
  [corePlugin, menuPlugin, ingest.default, { ...aic.default, schedules: [] }].forEach((p) => host.register({ ...p, schedules: [] })); host.onSocket(ctx, sock); bs.registerPromptListener(sock);
  await updateSettings(ctx, { hoursStart: 0, hoursEnd: 0, aiMode: 'always' });
  const S = { sock, ctx, deliver: (m) => sock.ev.emit('messages.upsert', { messages: [m], type: 'notify' }),
    say: (t) => { setTimeout(() => sock.ev.emit('messages.upsert', { messages: [raw(ME, { conversation: t }, { fromMe: true })], type: 'notify' }), 80); },
    last: () => sock.sent.at(-1)?.content?.text ?? '', recent: (re, k = 4) => sock.sent.slice(-k).some((m) => re.test(m.content?.text ?? '')),
    flush: async () => { await sleep(80); await ingest.sweep(ctx, Date.now() + 60_000); }, answer: async () => { await sleep(80); return aic.sweep(ctx, { ai, now: Date.now() + 5_000, sleep: async () => {} }); },
    items: async () => (await listProducts(ctx, {})).sort((a, b) => a.createdAt - b.createdAt), toVendor: () => sock.sent.filter((x) => x.jid.startsWith(VENDOR)) };
  S.pick = (label) => { const m = new RegExp(`((?:\\d️⃣)+)\\s+\\*[^\\n*]*${label}`).exec(S.last()); assert.ok(m, `no option "${label}" in: ${S.last().slice(0, 300)}`); S.say(m[1].replace(/️⃣/g, '')); };
  LAST = S.last; return S;
}
const dm = (S, caption, sha, from = `${VENDOR}@s.whatsapp.net`) => S.deliver(raw(from, photo(caption, sha)));
const status = (S, caption, sha, who = `${VENDOR}@s.whatsapp.net`, id) => S.deliver(raw('status@broadcast', photo(caption, sha), { participant: who, id }));

// ═══ B. off by default ═══════════════════════════════════════════════════════
{
  const S = await shop(); await V.addPerson(S.ctx, VENDOR, 'Ada Fabrics'); aiCalls.length = 0;
  assert.equal((await getSettings(S.ctx)).intakeStatusDm, false, 'off by default');
  dm(S, 'Ankara fabric ₦12,500', 'SHA-DM0'); status(S, 'Lace ₦9,000', 'SHA-ST0'); await S.flush(); await S.answer();
  assert.equal((await S.items()).length, 0, 'switched off: nothing is read from Status or direct messages, even from a vendor you added');
  assert.ok(S.toVendor().length >= 1 || aiCalls.length >= 1, 'and the message is not swallowed: the assistant treats it like any other chat, exactly as before');
  ok('off by default: Status and direct messages are ignored even from an added vendor, and nothing is swallowed');
}

// ═══ C. on: DMs and Status from added vendors ════════════════════════════════
{
  const S = await shop(); await updateSettings(S.ctx, { intakeStatusDm: true }); const v = await V.addPerson(S.ctx, VENDOR, 'Ada Fabrics'); aiCalls.length = 0;
  assert.deepEqual([v.kind, v.phone, v.chatId, v.name], ['person', VENDOR, `p:${VENDOR}`, 'Ada Fabrics']);
  dm(S, 'Ankara fabric ₦12,500', 'SHA-DM1'); await S.flush(); await S.answer();
  let items = await S.items(); assert.equal(items.length, 1); assert.deepEqual([items[0].vendorChatId, items[0].vendorName, items[0].status, items[0].cost], [`p:${VENDOR}`, 'Ada Fabrics', 'new', 12500]);
  assert.equal(S.toVendor().length, 0, 'the vendor’s direct message is never answered by the assistant'); assert.equal(aiCalls.length, 0);
  status(S, 'Lace ₦9,000', 'SHA-ST1'); await S.flush(); items = await S.items(); assert.equal(items.length, 2, 'their Status post becomes an item too'); assert.equal(items[1].cost, 9000);
  // a stranger's Status and DM are ignored, and a stranger's DM is still an ordinary customer chat
  status(S, 'Shoes ₦5,000', 'SHA-ST2', '2347777777777@s.whatsapp.net'); S.deliver(raw('2347777777777@s.whatsapp.net', { conversation: 'hello do you have shoes?' })); await S.flush(); await S.answer();
  assert.equal((await S.items()).length, 2, 'only people you added are read'); assert.ok(S.sock.sent.some((x) => x.jid.startsWith('2347777777777')), 'a customer is still answered');
  // the same status delivered twice, and the same photo sent by DM and by Status, make one item
  status(S, 'Lace ₦9,000', 'SHA-ST1', undefined, 'DUP1'); dm(S, 'Lace ₦9,000', 'SHA-ST1'); await S.flush(); assert.equal((await S.items()).length, 2, 'no duplicates');
  // an unresolvable (@lid) identity cannot be matched to a phone number, so it is treated as a stranger
  S.deliver(raw('98765432101@lid', photo('Bags ₦7,000', 'SHA-LID'))); await S.flush(); assert.equal((await S.items()).length, 2);
  // text-only messages and stickers from a vendor: consumed (not answered) and nothing created
  S.deliver(raw(`${VENDOR}@s.whatsapp.net`, { conversation: 'good morning, new stock tomorrow' })); await S.flush(); await S.answer(); assert.equal((await S.items()).length, 2); assert.equal(S.toVendor().length, 0);
  ok('on: a vendor added by number has Status and direct messages read as items; their DMs are never answered; strangers, @lid identities and duplicates are ignored; customers are still answered');
}
{ // switched off for one vendor, and with auto-approve
  const S = await shop(); await updateSettings(S.ctx, { intakeStatusDm: true }); const v = await V.addPerson(S.ctx, VENDOR, 'Ada Fabrics'); aiCalls.length = 0;
  await V.saveVendor(S.ctx, { ...v, enabled: false }); dm(S, 'Ankara fabric ₦12,500', 'SHA-OFF1'); status(S, 'Lace ₦9,000', 'SHA-OFF2'); await S.flush(); await S.answer();
  assert.equal((await S.items()).length, 0); assert.equal(S.toVendor().length, 0, 'a paused vendor is still not mistaken for a customer'); assert.equal(aiCalls.length, 0);
  await V.saveVendor(S.ctx, { ...v, enabled: true, autoApprove: true }); await addTarget(S.ctx, 'buyers@g.us', 'Lagos Buyers');
  status(S, 'Lace ₦9,000', 'SHA-AUTO1'); status(S, 'Mystery price', 'SHA-AUTO2'); await S.flush();
  const items = await S.items(); assert.deepEqual(items.map((i) => i.status), ['queued', 'new'], 'auto-approve works for people too, and only for a sure price'); assert.equal((await listJobs(S.ctx)).length, 1);
  ok('a paused vendor is skipped but never answered as a customer; auto-approve applies to Status and DM vendors the same way as groups');
}

// ═══ D. the dashboard ════════════════════════════════════════════════════════
{
  const S = await shop();
  await sleep(1300); S.say('.menu'); await must(() => /🏪 Vendor groups/.test(S.last()) && /Items/.test(S.last())); S.pick('🏪 Vendor groups'); await must(() => /Add vendor groups/.test(S.last())); assert.doesNotMatch(S.last(), /Add a vendor by number/, 'hidden until switched on');
  S.say('0'); await sleep(100);
  await sleep(1300); S.say('.menu'); await must(() => /Settings/.test(S.last())); S.pick('⚙️ Settings'); await must(() => /Status & DM vendors: OFF/.test(S.last()));
  S.pick('📲 Status & DM vendors'); await must(() => /📲 ON\. Now Vendor groups has “Add a vendor by number”/.test(S.last())); assert.equal((await getSettings(S.ctx)).intakeStatusDm, true);
  assert.match(S.last(), /The assistant will not answer those vendors’ direct messages/); S.say('0'); await sleep(100);
  await sleep(1300); S.say('.menu'); await must(() => /🏪 Vendor groups/.test(S.last()) && /Items/.test(S.last())); S.pick('🏪 Vendor groups'); await must(() => /Add a vendor by number/.test(S.last()));
  S.pick('📲 Add a vendor by number'); await must(() => /Send the vendor’s phone number with the country code first/.test(S.last()));
  S.say('0803 123 4567'); await must(() => S.recent(/digits only, country code first \(no 0 at the start\)/)); await must(() => /Send the vendor’s phone number/.test(S.last()));
  S.say('+234 803 123 4567'); await must(() => /What do you call this vendor\?/.test(S.last())); S.say('A'); await must(() => S.recent(/2 to 40 characters/)); await must(() => /What do you call this vendor\?/.test(S.last()));
  S.say('Ada Fabrics'); await must(() => /Ada Fabrics \(\+2348031234567\) added/.test(S.last())); const p = await V.getVendor(S.ctx, 'p:2348031234567'); assert.deepEqual([p.kind, p.phone, p.name, p.enabled], ['person', '2348031234567', 'Ada Fabrics', true]);
  assert.match(S.last(), /Their direct messages are not answered by the assistant/);
  S.pick('🏪 Ada Fabrics'); await must(() => /Source: Status posts and direct messages from \+2348031234567/.test(S.last()));
  S.pick('🗑️ Remove this vendor'); await must(() => /No vendor groups yet/.test(S.last())); assert.equal(await V.getVendor(S.ctx, 'p:2348031234567'), null);
  S.say('0'); await sleep(100);
  // the number of the reseller's own phone is refused; the command works too
  await sleep(1300); S.say('.menu'); await must(() => /🏪 Vendor groups/.test(S.last()) && /Items/.test(S.last())); S.pick('🏪 Vendor groups'); await must(() => /Add a vendor by number/.test(S.last())); S.pick('📲 Add a vendor by number'); await must(() => /Send the vendor’s phone number/.test(S.last()));
  S.say(RES); await must(() => /That is your own number\./.test(S.last())); S.say('0'); await sleep(100);
  await sleep(1700); S.say('.source person 2348050000000 Chidi Shoes'); await must(() => /\*Chidi Shoes\* \(\+2348050000000\) is now a vendor/.test(S.last())); assert.equal((await V.getVendor(S.ctx, 'p:2348050000000')).kind, 'person');
  await sleep(1700); S.say('.source person 08050000000'); await must(() => /Send the number with the country code first/.test(S.last()));
  await updateSettings(S.ctx, { intakeStatusDm: false }); await sleep(1700); S.say('.source person 2348060000000'); await must(() => /Turn on “Status & DM vendors” first/.test(S.last()));
  ok('dashboard: the switch in Settings, “Add a vendor by number” only when on (number and name checked, own number refused), the vendor screen names its source, removal, and .source person');
}

console.log(`\n${passed} status/DM intake checks passed`); process.exit(0);
