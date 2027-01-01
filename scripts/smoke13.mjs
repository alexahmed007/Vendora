// Stage 8a: auto-approve for trusted vendors, posting from a chosen hour, caption header/footer.
// Fake sockets and a fake clock only.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';

for (const v of ['MONGO_URL', 'POSTGRES_URL', 'MYSQL_URL', 'DB_URL']) {
  if (process.env[v]) { console.error(`Refusing to run: ${v} is set. Unset all database env vars.`); process.exit(1); }
}
process.env.DOTENV_CONFIG_PATH = '/nonexistent.env';
rmSync('./data', { recursive: true, force: true });
Object.assign(process.env, { ADMIN_NUMBER: '2348012345678', COMMAND_COOLDOWN_MS: '1', TIMEZONE: 'Africa/Lagos' });

const { config } = await import('../dist/config.js');
const tpl = await import('../dist/lib/captionTemplate.js');
const sched = await import('../dist/lib/schedule.js');
const { renderProduct } = await import('../dist/core/render.js');
const { DEFAULT_SETTINGS, getSettings, updateSettings } = await import('../dist/core/settings.js');
const { maybeAutoApprove } = await import('../dist/core/autoApprove.js');
const { approveItems } = await import('../dist/core/approve.js');
const { processGroup } = await import('../dist/plugins/ingest.js');
const { saveProduct, getProduct, listProducts, newProductId } = await import('../dist/core/catalog.js');
const { addVendor, saveVendor, getVendor } = await import('../dist/core/vendors.js');
const { addTarget } = await import('../dist/core/targets.js');
const { listJobs } = await import('../dist/core/queue.js');
const pub = await import('../dist/core/publisher.js');
const rep = await import('../dist/core/reports.js');
const { PluginHost } = await import('../dist/core/pluginHost.js');
const { TenantContext } = await import('../dist/core/tenantContext.js');
const bs = await import('../dist/ui/menuSession.js');
const corePlugin = (await import('../dist/plugins/core.js')).default;
const menuPlugin = (await import('../dist/plugins/menu.js')).default;

setInterval(() => {}, 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 2500) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (cond()) return true; await sleep(10); } return false; }
let LAST = () => '';
const must = async (cond, ms) => { if (!(await waitFor(cond, ms))) throw new Error(`timed out waiting for: ${cond.toString().slice(0, 150)}\n  last message: ${JSON.stringify(LAST().slice(0, 500))}`); };
let passed = 0; const ok = (n) => { passed++; console.log('  ✓', n); };
const HOUR = 3_600_000;
const T = Date.parse('2026-12-08T11:00:00+01:00');          // 11:00 in Lagos

const RES = '2348022222222'; const ME = `${RES}@s.whatsapp.net`;
function fakeSock() {
  const em = new EventEmitter();
  const sock = { ev: { on: (e, f) => em.on(e, f), off: (e, f) => em.off(e, f), emit: (e, p) => em.emit(e, p), removeAllListeners: () => em.removeAllListeners() }, user: { id: `${RES}:3@s.whatsapp.net` }, sent: [],
    async sendMessage(jid, content, opts) { const key = { id: `OUT${sock.sent.length + 1}`, remoteJid: jid, fromMe: true }; sock.sent.push({ jid, content, opts, key }); return { key, message: content }; } };
  return sock;
}
let seq = 0; let tn = 0;
const msg = ({ chat, text, fromMe = false }) => ({ key: { id: `M${++seq}`, remoteJid: chat, fromMe }, message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'R' });
const up = (sock, messages) => sock.ev.emit('messages.upsert', { messages, type: 'notify' });
async function shop() {
  const sock = fakeSock(); const n = ++tn;
  const ctx = new TenantContext({ id: `au${n}`, number: RES, status: 'active', plan: 't', expiresAt: null, createdAt: 0, sudo: [] }); ctx.attach(sock); ctx.markOnline();
  const host = new PluginHost({ sessions: { start: async () => ({}), stop: async () => {}, halt: async () => {}, get: () => undefined, list: () => [] } });
  [corePlugin, menuPlugin].forEach((p) => host.register(p)); host.onSocket(ctx, sock); bs.registerPromptListener(sock);
  // replies are delayed a moment: a real person is never faster than the menu re-arming itself
  const S = { sock, ctx, say: (t) => { setTimeout(() => up(sock, [msg({ chat: ME, fromMe: true, text: t })]), 80); }, last: () => sock.sent.at(-1)?.content?.text ?? '', recent: (re, k = 4) => sock.sent.slice(-k).some((m) => re.test(m.content?.text ?? '')) };
  // options from 10 up are drawn as several keycaps
  S.pick = (label) => { const m = new RegExp(`((?:\\d️⃣)+)\\s+\\*[^\\n*]*${label}`).exec(S.last()); assert.ok(m, `no option "${label}" in: ${S.last().slice(0, 300)}`); S.say(m[1].replace(/️⃣/g, '')); };
  LAST = S.last; return S;
}
const VG = 'vend1@g.us';
const img = (sha) => ({ type: 'image', mimetype: 'image/jpeg', sha, mediaKey: 'a2V5', directPath: `/p/${sha}`, url: `https://m/${sha}`, fileEncSha256: '', fileLength: 1000 });
const grp = (caption, sha) => ({ chatId: VG, sender: '2349011111111', items: [{ id: `G${sha}`, at: Date.now(), text: caption, media: img(sha) }], media: [img(sha)], caption, quotedId: null, firstAt: Date.now(), lastAt: Date.now(), reason: 'quiet' });
const mkProduct = async (ctx, over = {}) => { const id = newProductId(); const p = { id, vendorChatId: VG, vendorName: 'Shoe Plug', sender: '2349011111111', createdAt: Date.now(), updatedAt: Date.now(), status: 'new', media: [img(`SHA-${id}`)], hashes: [`SHA-${id}`], rawCaption: 'Sneakers ₦12,500', parsed: [], cost: 12500, manualPrice: null, needsReview: false, reposts: 0, priceHistory: [], sourceMessageIds: [`MID-${id}`], ...over }; await saveProduct(ctx, p); return p; };

// ═══ A. caption templates ════════════════════════════════════════════════════
{
  const vars = { price: '₦15,000', brand: 'Ada Home', contact: 'Order: 0801 234 5678' };
  assert.equal(tpl.applyTemplate('🔥 NEW ARRIVAL\nOnly {price}', vars), '🔥 NEW ARRIVAL\nOnly ₦15,000');
  assert.equal(tpl.applyTemplate('{Brand} · {CONTACT}', vars), 'Ada Home · Order: 0801 234 5678', 'placeholders are not case sensitive');
  assert.equal(tpl.applyTemplate('🔥 NEW\nOnly {price}', { ...vars, price: '' }), '🔥 NEW', 'a line whose value is missing is dropped, not left as "Only"');
  assert.equal(tpl.applyTemplate('{contact}', { ...vars, contact: '' }), ''); assert.equal(tpl.applyTemplate('', vars), ''); assert.equal(tpl.applyTemplate(undefined, vars), '');
  assert.equal(tpl.validateTemplate('  Only {price}  ').value, 'Only {price}');
  for (const bad of ['From {vendor}', '{shopname}', 'x'.repeat(201), 'a\nb\nc\nd\ne\nf']) assert.equal(tpl.validateTemplate(bad).ok, false, bad.slice(0, 20));
  assert.match(tpl.validateTemplate('From {vendor}').error, /don't know \{vendor\}.*\{price\}, \{brand\} and \{contact\}/, 'the vendor’s name can never be put in a caption');
  assert.equal(tpl.validateTemplate('{price} and {Price}').ok, true);
  ok('caption templates: {price} {brand} {contact} only (never the vendor), empty lines dropped, limits enforced');
}
{
  const s = { ...DEFAULT_SETTINGS, brandName: 'Ada Home', contactLine: 'Order: 0801 234 5678', markupPercent: 20, roundingStep: 100, captionHeader: '🔥 NEW ARRIVAL', captionFooter: 'Only {price} today\nDelivery nationwide' };
  const p = { id: 'x', vendorChatId: VG, vendorName: 'Shoe Plug', rawCaption: 'Sneakers ₦12,500', manualPrice: null, media: [], hashes: [], parsed: [], cost: 12500, needsReview: false, sourceMessageIds: [], priceHistory: [], reposts: 0, status: 'new', createdAt: 0, updatedAt: 0, sender: '' };
  const r = renderProduct(p, s, null); const plain = renderProduct(p, s, null, { template: false }).caption;
  assert.match(plain, /^Sneakers ₦15,000/); assert.match(plain, /Order: 0801 234 5678/, 'the cleaned caption is exactly what it was before templates existed');
  assert.equal(r.caption, `🔥 NEW ARRIVAL\n\n${plain}\n\nOnly ₦15,000 today\nDelivery nationwide`);
  assert.ok(!/Shoe Plug|12,500/.test(r.caption), 'neither the vendor nor their price appears');
  assert.equal(renderProduct({ ...p, rawCaption: 'Sneakers', cost: null, parsed: [] }, s, null).caption.split('\n\n').pop(), 'Delivery nationwide', 'an item with no price drops the {price} line');
  assert.equal(renderProduct(p, { ...s, captionHeader: '', captionFooter: '' }, null).caption, plain, 'no template = exactly the old caption');
  ok('render: header, cleaned caption, footer; vendor and their price never shown; assistant copy untouched; no template = unchanged');
}

// ═══ B. choosing an hour ═════════════════════════════════════════════════════
{
  const at = (h) => sched.nextLocalHour(T, 'Africa/Lagos', h);
  assert.equal(at(18), Date.parse('2026-12-08T18:00:00+01:00')); assert.equal(at(11), Date.parse('2026-12-09T11:00:00+01:00'), 'the same hour as now means tomorrow: it is never in the past'); assert.equal(at(0), Date.parse('2026-12-09T00:00:00+01:00')); assert.equal(at(12), Date.parse('2026-12-08T12:00:00+01:00'));
  assert.equal(sched.whenText(at(18), T, 'Africa/Lagos'), 'today at 18:00'); assert.equal(sched.whenText(at(7), T, 'Africa/Lagos'), 'tomorrow at 07:00'); assert.match(sched.whenText(T + 5 * 24 * HOUR, T, 'Africa/Lagos'), /^on 2026-12-13 at 11:00$/);
  assert.equal(sched.nextLocalHour(T, 'Asia/Kolkata', 18), Date.parse('2026-12-08T18:00:00+05:30'), 'half-hour time zones work too (it is 15:30 there)');
  assert.equal(sched.nextLocalHour(T, 'Asia/Kolkata', 12), Date.parse('2026-12-09T12:00:00+05:30'), '…and 12:00 there has passed, so it is tomorrow');
  ok('hour picking: the next time the local clock shows that hour, never in the past, readable as today/tomorrow');
}

// ═══ C. auto-approve decisions ═══════════════════════════════════════════════
{
  const S = await shop(); const ctx = S.ctx;
  const vendor = await addVendor(ctx, VG, 'Shoe Plug'); await addTarget(ctx, 'buyers@g.us', 'Lagos Buyers');
  const trusted = { ...vendor, autoApprove: true }; await saveVendor(ctx, trusted);
  const why = async (over, v = trusted) => { const p = await mkProduct(ctx, over); const r = await maybeAutoApprove(ctx, p, v); return r.approved ? 'approved' : r.reason; };
  assert.equal(await why({}, vendor), 'vendor-not-trusted'); assert.equal((await listProducts(ctx, { status: 'new' })).length, 1, 'untrusted: nothing changes');
  assert.equal(await why({ needsReview: true }), 'unsure-price'); assert.equal(await why({ cost: null, needsReview: true }), 'unsure-price'); assert.equal(await why({ cost: 0 }), 'unsure-price'); assert.equal(await why({ status: 'ignored' }), 'not-new');
  await updateSettings(ctx, { postingEnabled: false }); assert.equal(await why({}), 'posting-off'); await updateSettings(ctx, { postingEnabled: true });
  const before = (await listProducts(ctx, { status: 'queued' })).length; assert.equal(before, 0, 'none of the refused ones reached the queue'); assert.equal((await listJobs(ctx)).length, 0);
  assert.equal(await why({}), 'approved'); const jobs = await listJobs(ctx); assert.equal(jobs.length, 1); assert.deepEqual([jobs[0].state, jobs[0].target.jid], ['pending', 'buyers@g.us']);
  const done = (await listProducts(ctx, { status: 'queued' }))[0]; assert.equal(done.autoApproved, true); assert.equal(S.sock.sent.filter((x) => x.jid === 'buyers@g.us').length, 0, 'approving never sends anything itself: the posting limits decide when');
  await updateSettings(ctx, { autoApproveMaxPending: 2 }); assert.equal(await why({}), 'approved'); assert.equal(await why({}), 'queue-full', 'with 2 already waiting it stops adding');
  assert.equal((await listProducts(ctx, { status: 'new' })).filter((p) => p.autoApproved).length, 0, 'a refused item is left under New items, untouched');
  const S2 = await shop(); const v2 = { ...(await addVendor(S2.ctx, VG, 'V')), autoApprove: true }; await saveVendor(S2.ctx, v2);
  assert.equal(await (async () => { const p = await mkProduct(S2.ctx, {}); const r = await maybeAutoApprove(S2.ctx, p, v2); return r.approved ? 'approved' : r.reason; })(), 'no-targets', 'nowhere to post: the item stays for the reseller instead of piling up');
  ok('auto-approve: only trusted vendors, only a sure price, posting on, a place to post and a short waiting line; refused items stay untouched; approving never sends');
}

// ═══ D. through ingest: the real path from a vendor post ═════════════════════
{
  const S = await shop(); const ctx = S.ctx;
  await addVendor(ctx, VG, 'Shoe Plug'); await addTarget(ctx, 'buyers@g.us', 'Lagos Buyers');
  let r = await processGroup(ctx, grp('Sneakers ₦12,500', 'S1')); assert.deepEqual([r.kind, r.autoApproved], ['created', undefined]); assert.equal((await getProduct(ctx, r.productId)).status, 'new', 'switch off: as before');
  await saveVendor(ctx, { ...(await getVendor(ctx, VG)), autoApprove: true });
  r = await processGroup(ctx, grp('Sneakers ₦13,500', 'S2')); assert.deepEqual([r.kind, r.autoApproved], ['created', true]); const p = await getProduct(ctx, r.productId); assert.equal(p.status, 'queued'); assert.equal(p.autoApproved, true);
  for (const [cap, sha] of [['Shoes 5000 or 6500 depending', 'S3'], ['Call for price', 'S4']]) { const x = await processGroup(ctx, grp(cap, sha)); assert.equal(x.autoApproved, undefined, cap); assert.equal((await getProduct(ctx, x.productId)).status, 'new', `“${cap}” waits for the reseller`); }
  const again = await processGroup(ctx, grp('Sneakers ₦13,500', 'S2')); assert.equal(again.kind, 'repost', 'a re-post is not auto-approved again');
  const d = await rep.gatherReport(ctx, 'today'); assert.deepEqual([d.imported, d.autoApproved], [4, 1]); assert.match(rep.formatReport(d, { brand: '', symbol: '₦' }), /4 new items from vendors \(1 auto-approved\)/);
  assert.doesNotMatch(rep.formatReport({ ...d, autoApproved: 0 }, { brand: '', symbol: '₦' }), /auto-approved/);
  ok('ingest: a trusted vendor’s sure-priced post is queued at once; unsure and missing prices wait; re-posts are not re-approved; the daily summary says how many were auto-approved');
}

// ═══ E. a chosen hour only delays the start ══════════════════════════════════
{
  const S = await shop(); const ctx = S.ctx; await addTarget(ctx, 'buyers@g.us', 'Lagos Buyers');
  const a = await mkProduct(ctx), b = await mkProduct(ctx);
  // 18:00 local at least 8 hours ahead. The jobs get notBefore = the REAL clock, so the fake clock used below
  // (6 hours before `at`, i.e. 12:00 local, never quiet hours) must be later than the real clock or the
  // unscheduled item is not due yet. A plain "next 18:00" failed whenever tests ran between 12:00 and 18:00 local.
  const at = sched.nextLocalHour(Date.now() + 8 * HOUR, config.timeZone, 18);
  await approveItems(ctx, [a.id], { notBefore: at }); await approveItems(ctx, [b.id]);
  const jobs = Object.fromEntries((await listJobs(ctx)).map((j) => [j.productId, j])); assert.equal(jobs[a.id].notBefore, at); assert.ok(jobs[b.id].notBefore <= Date.now());
  const sent = []; const sender = { sendGroup: async (c, jid, p) => { sent.push([jid, p.caption]); return [`G${sent.length}`]; }, sendStatus: async () => [] };
  const noon = Date.parse('2026-12-08T12:00:00+01:00'), evening = Date.parse('2026-12-08T19:00:00+01:00');
  await updateSettings(ctx, { gapMinSec: 1, gapMaxSec: 1 });
  await pub.runOnce(ctx, { sender, now: () => at - 6 * HOUR, rand: () => 0, notify: async () => {} });
  assert.equal(sent.length, 1, 'the unscheduled one goes out'); assert.equal((await getProduct(ctx, b.id)).status, 'posted');
  const idle = await pub.runOnce(ctx, { sender, now: () => at - HOUR, rand: () => 0, notify: async () => {} }); assert.equal(idle.kind, 'idle', 'before the chosen hour the scheduled item is not due');
  assert.equal((await getProduct(ctx, a.id)).status, 'queued');
  const r = await pub.runOnce(ctx, { sender, now: () => at + 2 * 60_000, rand: () => 0, notify: async () => {} });
  assert.ok(['sent', 'blocked'].includes(r.kind)); if (r.kind === 'blocked') assert.ok(['gap', 'quiet'].includes(r.reason), 'only the usual limits can hold it back now');
  // a chosen hour inside quiet hours still waits for quiet hours to end: the limits are not bypassed
  const q = await mkProduct(ctx); const night = sched.nextLocalHour(Date.now(), config.timeZone, 1);        // the next 01:00 local (queueing uses the real clock, so the test must too) await updateSettings(ctx, { quietStart: 23, quietEnd: 6 });
  await approveItems(ctx, [q.id], { notBefore: night });
  const blocked = await pub.runOnce(ctx, { sender, now: () => night + 60_000, rand: () => 0, notify: async () => {} });
  assert.deepEqual([blocked.kind, blocked.reason], ['blocked', 'quiet'], 'a scheduled hour never overrides quiet hours');
  ok('a chosen hour only delays the start: other items still go out, nothing goes early, and quiet hours, caps and gaps still apply');
}

// ═══ F. the dashboard ════════════════════════════════════════════════════════
{
  const S = await shop(); const ctx = S.ctx;
  await addVendor(ctx, VG, 'Shoe Plug'); await addTarget(ctx, 'buyers@g.us', 'Lagos Buyers');
  // vendor screen toggle
  await sleep(1300); S.say('.menu'); await must(() => /Vendor groups/.test(S.last()));
  S.pick('🏪 Vendor groups'); await must(() => /Shoe Plug/.test(S.last())); S.pick('Shoe Plug'); await must(() => /Auto-approve: off/.test(S.last()));
  S.pick('🤖 Auto-approve: OFF'); await must(() => /Auto-approve is ON for this vendor/.test(S.last())); assert.equal((await getVendor(ctx, VG)).autoApprove, true);
  assert.match(S.last(), /If I am not sure of a price, or 30 items are already waiting, the item stays under New items for you/);
  await must(() => true); S.pick('🤖 Auto-approve: ON'); await must(() => /Auto-approve is OFF/.test(S.last())); assert.equal((await getVendor(ctx, VG)).autoApprove, false);
  S.say('0'); await sleep(60);
  // settings: caption header (a bad one is refused and re-asked), footer, removal, auto-approve limit
  await sleep(1300); S.say('.menu'); await must(() => /Settings/.test(S.last())); S.pick('⚙️ Settings'); await must(() => /Caption header/.test(S.last()));
  S.pick('📝 Caption header'); await must(() => /Send your caption header/.test(S.last()));
  S.say('From {vendor}'); await must(() => S.recent(/Use only \{price\}, \{brand\} and \{contact\}/)); await must(() => /Send your caption header/.test(S.last())); assert.equal((await getSettings(ctx)).captionHeader, '');
  S.say('🔥 NEW ARRIVAL'); await must(() => /Saved\. It will look like this:\n🔥 NEW ARRIVAL/.test(S.last())); assert.equal((await getSettings(ctx)).captionHeader, '🔥 NEW ARRIVAL');
  S.pick('📝 Caption footer'); await must(() => /Send your caption footer/.test(S.last())); S.say('Only {price}\nOrder: {contact}'); await must(() => /Saved\. It will look like this:\nOnly ₦15,000\nOrder: Order: 0801 234 5678/.test(S.last()));
  S.pick('📝 Caption footer'); await must(() => /Send your caption footer/.test(S.last())); S.say('-'); await must(() => /Caption footer removed/.test(S.last())); assert.equal((await getSettings(ctx)).captionFooter, '');
  S.pick('🤖 Auto-approve limit'); await must(() => /Auto-approve stops adding/.test(S.last())); S.say('500'); await must(() => S.recent(/1 to 200|between 1 and 200|1 and 200/i)); await must(() => /Auto-approve stops adding/.test(S.last()));   // wait for the question to be asked again
  S.say('12'); await must(() => /at most 12 items waiting/.test(S.last())); assert.equal((await getSettings(ctx)).autoApproveMaxPending, 12);
  S.say('0'); await sleep(60);
  // the item screen: approve for a set hour
  const item = await mkProduct(ctx); await sleep(1300); S.say('.menu'); await must(() => /Items/.test(S.last())); S.pick('📦 Items'); await must(() => /New items/.test(S.last()));
  S.say('1'); await must(() => /Approve for a set hour/.test(S.last())); S.pick('🕒 Approve for a set hour'); await must(() => /From which hour/.test(S.last()));
  S.say('25'); await must(() => S.recent(/0 and 23|between 0 and 23|0 to 23/i)); await must(() => /From which hour/.test(S.last())); S.say('18');
  await must(() => /Approved\. It will be posted from (today|tomorrow) at 18:00, at your usual pace\./.test(S.last()) || S.recent(/It will be posted from/, 6));
  const job = (await listJobs(ctx)).find((j) => j.productId === item.id); assert.ok(job && job.notBefore > Date.now() - 1000); assert.equal(new Date(job.notBefore).getUTCHours(), 17, '18:00 in Lagos is 17:00 UTC'); assert.equal((await getProduct(ctx, item.id)).status, 'queued');
  S.say('0'); await sleep(60);
  // approve all, from a set hour; one inside quiet hours is warned about
  const x1 = await mkProduct(ctx), x2 = await mkProduct(ctx), unsure = await mkProduct(ctx, { needsReview: true, cost: 5000 });
  await sleep(1300); S.say('.menu'); await must(() => /Items/.test(S.last())); S.pick('📦 Items'); await must(() => /Approve all/.test(S.last())); S.pick('✅ Approve all'); await must(() => /Approve and queue 2 items/.test(S.last()));
  S.pick('🕒 Approve for a set hour'); await must(() => /Start posting them from which hour/.test(S.last())); S.say('2');
  await must(() => S.recent(/Approved 2 and queued 2\. They start going out (today|tomorrow) at 02:00, gradually\. That is inside your quiet hours \(23:00 to 6:00\)/, 6));
  const js = await listJobs(ctx); assert.equal(js.filter((j) => [x1.id, x2.id].includes(j.productId)).length, 2); assert.equal((await getProduct(ctx, unsure.id)).status, 'new', 'an unsure price still waits for you');
  ok('dashboard: vendor auto-approve toggle, caption header/footer with validation and a preview, auto-approve limit, approve-for-a-set-hour on an item and on approve-all (with the quiet-hours warning)');
}

console.log(`\n${passed} stage-8a checks passed`); process.exit(0);
