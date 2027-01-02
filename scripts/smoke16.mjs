// Stage 8d: logo watermark on posted photos, and duplicate-photo detection at ingest.
// Real image bytes (made with sharp), fake sockets and fake WhatsApp downloads.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';

for (const v of ['MONGO_URL', 'POSTGRES_URL', 'MYSQL_URL', 'DB_URL']) {
  if (process.env[v]) { console.error(`Refusing to run: ${v} is set. Unset all database env vars.`); process.exit(1); }
}
process.env.DOTENV_CONFIG_PATH = '/nonexistent.env';
rmSync('./data', { recursive: true, force: true });
Object.assign(process.env, { ADMIN_NUMBER: '2348012345678', COMMAND_COOLDOWN_MS: '1', TIMEZONE: 'Africa/Lagos' });

const sharp = (await import('sharp')).default;
const { config } = await import('../dist/config.js');
const { hammingDistance } = await import('../dist/lib/perceptualHash.js');
const { dhash, prepareLogo, watermarkImage } = await import('../dist/core/imageTools.js');
const { saveLogo, getLogo, removeLogo, logoBuffer } = await import('../dist/core/branding.js');
const { setMediaDownloader } = await import('../dist/core/mediaDownload.js');
const { makeSender } = await import('../dist/core/sender.js');
const { DEFAULT_SETTINGS, getSettings, updateSettings } = await import('../dist/core/settings.js');
const { processGroup } = await import('../dist/plugins/ingest.js');
const { saveProduct, getProduct, listProducts, newProductId } = await import('../dist/core/catalog.js');
const { addVendor, saveVendor, getVendor } = await import('../dist/core/vendors.js');
const { addTarget } = await import('../dist/core/targets.js');
const { approveItems } = await import('../dist/core/approve.js');
const { maybeAutoApprove } = await import('../dist/core/autoApprove.js');
const pub = await import('../dist/core/publisher.js');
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

// ── real test images ──────────────────────────────────────────────────────────
/** A structured 320×240 photo whose colours depend on `seed`: different seeds are clearly different pictures. */
async function photo(seed, w = 320, h = 240, fmt = 'jpeg') {
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const block = ((x >> 5) + ((y >> 5) * 2) + seed) % 3;
      raw[i] = (50 + block * 60 + ((x + y + seed) % 17)) % 200;
      raw[i + 1] = ((x * 3 + y + seed * 11) % 200) + 20;
      raw[i + 2] = ((y * 2 + x * 5 + seed * 13) % 200) + 20;
    }
  }
  const img = sharp(raw, { raw: { width: w, height: h, channels: 3 } });
  return fmt === 'png' ? img.png().toBuffer() : img.jpeg({ quality: 90 }).toBuffer();
}
/** Count near-white pixels inside a rectangle of an image (used to see whether the white logo landed there). */
async function whitePixels(bytes, left, top, width, height) {
  const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let n = 0;
  for (let y = top; y < Math.min(top + height, info.height); y++) {
    for (let x = left; x < Math.min(left + width, info.width); x++) {
      const i = (y * info.width + x) * info.channels;
      if (data[i] > 245 && data[i + 1] > 245 && data[i + 2] > 245) n++;
    }
  }
  return n;
}
const PHOTO_A = await photo(1), PHOTO_B = await photo(2), PHOTO_C = await photo(3);
const PHOTO_A_RE = await sharp(PHOTO_A).resize(220, 165).jpeg({ quality: 45 }).toBuffer();       // "re-compressed" copy
const PHOTO_A_WEBP = await sharp(PHOTO_A).webp({ quality: 60 }).toBuffer();
const LOGO = await sharp({ create: { width: 120, height: 60, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } }).png().toBuffer();

// ── fakes (same style as the other suites) ────────────────────────────────────
const RES = '2348022222222'; const ME = `${RES}@s.whatsapp.net`;
function fakeSock() {
  const em = new EventEmitter();
  const sock = { ev: { on: (e, f) => em.on(e, f), off: (e, f) => em.off(e, f), emit: (e, p) => em.emit(e, p), removeAllListeners: () => em.removeAllListeners() }, user: { id: `${RES}:3@s.whatsapp.net` }, sent: [],
    async sendMessage(jid, content, opts) { const key = { id: `OUT${sock.sent.length + 1}`, remoteJid: jid, fromMe: true }; sock.sent.push({ jid, content, opts, key }); return { key, message: content }; } };
  return sock;
}
let seq = 0; let tn = 0;
const msg = ({ chat, text, fromMe = false }) => ({ key: { id: `M${++seq}`, remoteJid: chat, fromMe }, message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'R' });
const imgMsg = (chat, descriptor) => ({
  key: { id: `M${++seq}`, remoteJid: chat, fromMe: true },
  message: { imageMessage: { caption: '', mimetype: descriptor.mimetype ?? 'image/png', fileSha256: Buffer.from(descriptor.sha).toString('base64'), mediaKey: Buffer.from('key').toString('base64'), directPath: descriptor.directPath, url: '', fileEncSha256: '', fileLength: 100 } },
  messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'R',
});
const up = (sock, messages) => sock.ev.emit('messages.upsert', { messages, type: 'notify' });
function tenant(sock, id) {
  const ctx = new TenantContext({ id: id ?? `w${++tn}`, number: RES, status: 'active', plan: 't', expiresAt: null, createdAt: 0, sudo: [] });
  ctx.attach(sock); ctx.markOnline(); return ctx;
}
async function shop() {
  const sock = fakeSock(); const ctx = tenant(sock);
  const host = new PluginHost({ sessions: { start: async () => ({}), stop: async () => {}, halt: async () => {}, get: () => undefined, list: () => [] } });
  [corePlugin, menuPlugin].forEach((p) => host.register(p)); host.onSocket(ctx, sock); bs.registerPromptListener(sock);
  const S = { sock, ctx, say: (t) => { setTimeout(() => up(sock, [msg({ chat: ME, fromMe: true, text: t })]), 80); }, img: (d) => { setTimeout(() => up(sock, [imgMsg(ME, d)]), 80); }, last: () => sock.sent.at(-1)?.content?.text ?? '', recent: (re, k = 4) => sock.sent.slice(-k).some((m) => re.test(m.content?.text ?? '')) };
  S.pick = (label) => { const m = new RegExp(`((?:\\d️⃣)+)\\s+\\*[^\\n*]*${label}`).exec(S.last()); assert.ok(m, `no option "${label}" in: ${S.last().slice(0, 300)}`); S.say(m[1].replace(/️⃣/g, '')); };
  LAST = S.last; return S;
}

// ═══ A. picture fingerprints ══════════════════════════════════════════════════
{
  assert.equal(hammingDistance('00ff', '00ff'), 0);
  assert.equal(hammingDistance('0000', 'ffff'), 16); assert.equal(hammingDistance('0000', '00ff'), 8);
  assert.equal(hammingDistance('zz', 'zz'), 64, 'garbage counts as completely different'); assert.equal(hammingDistance('abcd', 'ab'), 64);

  const hA = await dhash(PHOTO_A), hB = await dhash(PHOTO_B), hC = await dhash(PHOTO_C);
  for (const h of [hA, hB, hC]) assert.match(h, /^[0-9a-f]{16}$/, 'a 64-bit fingerprint as 16 hex chars');
  assert.equal(await dhash(PHOTO_A), hA, 'the same bytes always give the same fingerprint');
  const hRe = await dhash(PHOTO_A_RE), hWebp = await dhash(PHOTO_A_WEBP), hPng = await dhash(await photo(1, 320, 240, 'png'));
  assert.ok(hammingDistance(hA, hRe) <= config.phashMaxDistance, `a re-compressed, resized copy is the same picture (distance ${hammingDistance(hA, hRe)})`);
  assert.ok(hammingDistance(hA, hWebp) <= config.phashMaxDistance, `a WebP copy is the same picture (distance ${hammingDistance(hA, hWebp)})`);
  assert.ok(hammingDistance(hA, hPng) <= config.phashMaxDistance, `a PNG copy is the same picture (distance ${hammingDistance(hA, hPng)})`);
  const AB = hammingDistance(hA, hB), AC = hammingDistance(hA, hC), BC = hammingDistance(hB, hC);
  assert.ok(AB > config.phashMaxDistance && AC > config.phashMaxDistance && BC > config.phashMaxDistance, `different photos are far apart (${AB}, ${AC}, ${BC} bits; limit ${config.phashMaxDistance})`);
  await assert.rejects(dhash(Buffer.from('this is not an image')), 'garbage is not hashed');
  assert.equal(config.phashMaxDistance, 8, 'default distance threshold');
  ok('fingerprint: same picture after re-compression / resize / WebP / PNG stays close; different photos are far apart; garbage is rejected');
}

// ═══ B. the logo: prepared, stored, removed ═══════════════════════════════════
{
  const S = await shop(); const ctx = S.ctx;
  const big = await sharp({ create: { width: 1000, height: 1400, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } } }).jpeg().toBuffer();
  const p = await prepareLogo(big);
  assert.equal(p.bytes.subarray(1, 4).toString(), 'PNG', 'the logo is stored as PNG');
  assert.ok(p.width <= 512 && p.height <= 512 && p.height > p.width, 'shrunk to fit 512×512, never stretched');
  await assert.rejects(prepareLogo(Buffer.from('not an image')), /not an image/);
  await assert.rejects(prepareLogo(Buffer.alloc(0)), /empty/);
  await assert.rejects(prepareLogo(Buffer.alloc(6 * 1024 * 1024, 1)), /too large/);

  assert.equal(await getLogo(ctx), null); assert.equal(await logoBuffer(ctx), null);
  const saved = await saveLogo(ctx, LOGO);
  assert.deepEqual([saved.width, saved.height, saved.mimetype], [120, 60, 'image/png']);
  assert.ok((await getLogo(ctx)).bytes === saved.bytes, 'the stored record is readable back');
  assert.ok((await logoBuffer(ctx)).equals(LOGO), 'the bytes round-trip unchanged (already a small PNG)');
  assert.equal(await removeLogo(ctx), true); assert.equal(await removeLogo(ctx), false);
  assert.equal(await getLogo(ctx), null, 'removed');
  ok('logo: any photo is normalised to PNG inside 512×512; non-images and oversized files are refused; saved, read back and removed per tenant');
}

// ═══ C. the watermark itself ═════════════════════════════════════════════════
{
  const before = await whitePixels(PHOTO_A, 0, 0, 320, 240);
  assert.equal(before, 0, 'the test photo has no white pixels before');
  const out = await watermarkImage(PHOTO_A, LOGO);
  const meta = await sharp(out.data).metadata();
  assert.deepEqual([meta.width, meta.height, out.mimetype], [320, 240, 'image/jpeg'], 'same size, still a JPEG (the photo keeps its format)');
  // 320 wide: logo 22% = 70px wide (35 high), margin 8 → x 242..312, y 197..232
  assert.ok(await whitePixels(out.data, 242, 197, 70, 35) > 1500, 'the logo is in the bottom-right corner');
  assert.equal(await whitePixels(out.data, 0, 0, 200, 120), 0, 'the rest of the photo is not painted');
  const png = await watermarkImage(await photo(1, 320, 240, 'png'), LOGO);
  assert.equal(png.mimetype, 'image/png', 'a PNG stays a PNG');
  const tiny = await watermarkImage(await photo(1, 80, 60), LOGO);
  assert.deepEqual([(await sharp(tiny.data).metadata()).width, (await sharp(tiny.data).metadata()).height], [80, 60], 'a small photo works too');
  await assert.rejects(watermarkImage(Buffer.from('not an image'), LOGO), 'a broken photo is refused (the sender then posts it unchanged)');
  ok('watermark: bottom-right, about a fifth of the width, the rest of the photo untouched; JPEG stays JPEG, PNG stays PNG; small photos work; a broken photo raises');
}

// ═══ D. the sender stamps photos, never videos, never blocks a post ═══════════
{
  const sock = fakeSock(); const ctx = tenant(sock);
  const imgD = (sha, type = 'image') => ({ type, mimetype: type === 'video' ? 'video/mp4' : 'image/jpeg', sha, mediaKey: 'k', directPath: `/p/${sha}`, url: '', fileEncSha256: '', fileLength: 1000 });
  const files = { a: PHOTO_A, b: PHOTO_B, bad: Buffer.from('broken'), vid: Buffer.from('fake video bytes') };
  const sender = makeSender({ download: async (d) => files[d.directPath.slice(3)], sleep: async () => {} });

  await sender.sendGroup(ctx, 'g@g.us', { media: [imgD('a')], caption: 'plain' });
  assert.ok(sock.sent.at(-1).content.image.equals(PHOTO_A), 'no watermark in the payload → the exact original bytes go out');

  await sender.sendGroup(ctx, 'g@g.us', { media: [imgD('a'), imgD('b')], caption: 'branded', watermark: { logo: LOGO } });
  const sent = sock.sent.slice(-2);
  for (const m of sent) {
    assert.equal(m.content.mimetype, 'image/jpeg');
    assert.ok(await whitePixels(m.content.image, m.content.image.length ? (await sharp(m.content.image).metadata()).width - 90 : 0, (await sharp(m.content.image).metadata()).height - 60, 90, 60) > 1000, 'each photo in the post gets the logo');
    assert.ok(!m.content.image.equals(PHOTO_A) && !m.content.image.equals(PHOTO_B), 'the sent bytes are the watermarked photo');
  }
  assert.equal(sent[0].content.caption, 'branded'); assert.equal(sent[1].content.caption, undefined, 'caption stays on the first photo only');

  await sender.sendGroup(ctx, 'g@g.us', { media: [imgD('bad')], caption: 'broken photo', watermark: { logo: LOGO } });
  assert.ok(sock.sent.at(-1).content.image.equals(files.bad), 'a photo that cannot be decoded is posted unchanged (never blocks a post)');

  await sender.sendGroup(ctx, 'g@g.us', { media: [imgD('vid', 'video')], caption: 'a video', watermark: { logo: LOGO } });
  assert.ok(sock.sent.at(-1).content.video.equals(files.vid), 'videos are never touched');

  await sender.sendStatus(ctx, ['x@s.whatsapp.net'], { media: [imgD('a')], caption: 'status', watermark: { logo: LOGO } });
  const st = sock.sent.at(-1);
  assert.equal(st.jid, 'status@broadcast');
  assert.ok(await whitePixels(st.content.image, 320 - 90, 240 - 60, 90, 60) > 1000, 'the status photo gets the logo too');
  ok('sender: every photo (group and status) gets the logo when the payload carries one; videos, broken photos and posts without a watermark go out byte-for-byte unchanged');
}

// ═══ E. publishing passes the logo only when the switch is on ════════════════
{
  const S = await shop(); const ctx = S.ctx;
  await addTarget(ctx, 'buyers@g.us', 'Lagos Buyers'); await updateSettings(ctx, { gapMinSec: 1, gapMaxSec: 1, quietStart: 0, quietEnd: 0 });
  const imgD = (sha) => ({ type: 'image', mimetype: 'image/jpeg', sha, mediaKey: 'k', directPath: `/p/${sha}`, url: '', fileEncSha256: '', fileLength: 1000 });
  const p = { id: newProductId(), vendorChatId: 'v@g.us', vendorName: 'V', sender: '1', createdAt: 1, updatedAt: 1, status: 'new', media: [imgD(`S-${Date.now()}`)], hashes: [], rawCaption: 'Shoes ₦10,000', parsed: [], cost: 10000, manualPrice: null, needsReview: false, reposts: 0, priceHistory: [], sourceMessageIds: [] };
  await saveProduct(ctx, p); await approveItems(ctx, [p.id]);
  const payloads = []; const sender = { sendGroup: async (c, jid, payload) => { payloads.push(payload); return ['OUT1']; }, sendStatus: async () => [] };
  const run = () => pub.runOnce(ctx, { sender, rand: () => 0, notify: async () => {}, now: () => Date.now() + 10_000 });

  await saveLogo(ctx, LOGO); await updateSettings(ctx, { watermarkEnabled: false });
  await run(); assert.equal(payloads.at(-1).watermark, undefined, 'watermark OFF: no logo in the payload even when one is saved');

  const p2 = { ...p, id: newProductId(), sourceMessageIds: [] }; await saveProduct(ctx, p2); await approveItems(ctx, [p2.id]);
  await updateSettings(ctx, { watermarkEnabled: true });
  await pub.runOnce(ctx, { sender, rand: () => 0, notify: async () => {}, now: () => Date.now() + 200_000 });
  assert.ok(Array.isArray(payloads) && payloads.length >= 2);
  assert.ok(payloads.some((x) => x.watermark?.logo?.equals(LOGO)), 'watermark ON with a saved logo: the payload carries the logo bytes');

  const S2 = await shop(); await addTarget(S2.ctx, 'buyers@g.us', 'B'); await updateSettings(S2.ctx, { gapMinSec: 1, gapMaxSec: 1, quietStart: 0, quietEnd: 0 });
  const p3 = { ...p, id: newProductId(), vendorChatId: 'v@g.us', sourceMessageIds: [], hashes: [] }; await saveProduct(S2.ctx, p3); await approveItems(S2.ctx, [p3.id]);
  await updateSettings(S2.ctx, { watermarkEnabled: true });      // on, but no logo saved for this shop
  const got = []; await pub.runOnce(S2.ctx, { sender: { sendGroup: async (c, jid, payload) => { got.push(payload); return ['X']; }, sendStatus: async () => [] }, rand: () => 0, notify: async () => {}, now: () => Date.now() + 10_000 });
  assert.equal(got.at(-1)?.watermark, undefined, 'watermark ON but no logo saved: photos go out untouched');
  ok('publisher: the logo is loaded and attached only when the watermark is ON and a logo is saved; the setting is per shop');
}

// ═══ F. duplicate photos at ingest ════════════════════════════════════════════
const VG1 = 'vend1@g.us', VG2 = 'vend2@g.us';
const img = (sha, type = 'image') => ({ type, mimetype: type === 'video' ? 'video/mp4' : 'image/jpeg', sha, mediaKey: 'k', directPath: `/p/${sha}`, url: '', fileEncSha256: '', fileLength: 1000 });
const grp = (chatId, caption, sha) => ({ chatId, sender: '2349011111111', items: [{ id: `G${sha}`, at: Date.now(), text: caption, media: img(sha) }], media: [img(sha)], caption, quotedId: null, firstAt: Date.now(), lastAt: Date.now(), reason: 'quiet' });
{
  const S = await shop(); const ctx = S.ctx;
  const files = { 'sha-A': PHOTO_A, 'sha-A-re': PHOTO_A_RE, 'sha-A-re2': PHOTO_A_WEBP, 'sha-B': PHOTO_B };
  const download = async (d) => { const b = files[d.sha]; if (!b) throw new Error('media expired'); return b; };
  const run = (g) => processGroup(ctx, g, { download });
  const v1 = await addVendor(ctx, VG1, 'Shoe Plug'); await saveVendor(ctx, { ...v1, autoApprove: true });
  const v2 = await addVendor(ctx, VG2, 'Lagos Wholesale'); await saveVendor(ctx, { ...v2, autoApprove: true });
  await addTarget(ctx, 'buyers@g.us', 'Lagos Buyers');

  // first post: new item, fingerprinted, auto-approved (trusted vendor, no duplicate)
  let r = await run(grp(VG1, 'Sneakers ₦12,500', 'sha-A'));
  assert.deepEqual([r.kind, r.autoApproved, r.duplicateOf], ['created', true, undefined]);
  const first = await getProduct(ctx, r.productId);
  assert.match(first.phash, /^[0-9a-f]{16}$/, 'the item carries its photo fingerprint');
  assert.equal(first.duplicateOf, undefined);

  // the SAME vendor posts the same picture again, re-compressed (different WhatsApp hash): a re-post, not a second item
  r = await processGroup(ctx, grp(VG1, 'Sneakers ₦13,500', 'sha-A-re'), { download });
  assert.deepEqual([r.kind, r.productId], ['repost', first.id], 'recognised as the same item by its picture');
  const re = await getProduct(ctx, first.id);
  assert.equal(re.reposts, 1); assert.equal(re.cost, 13500); assert.equal(re.priceHistory.length, 2);
  assert.ok(re.hashes.includes('sha-A-re'), 'the new file hash is remembered for exact re-posts too');
  assert.equal((await listProducts(ctx)).length, 1, 'still one item');

  // a DIFFERENT vendor posts the same picture (another re-upload): new item, flagged, NOT auto-approved
  r = await processGroup(ctx, grp(VG2, 'Sneakers ₦12,000', 'sha-A-re2'), { download });
  assert.deepEqual([r.kind, r.autoApproved, r.duplicateOf], ['created', undefined, first.id], 'flagged as a possible duplicate, left for the reseller');
  const dup = await getProduct(ctx, r.productId);
  assert.equal(dup.status, 'new', 'a possible duplicate is never auto-approved');
  assert.equal(dup.autoApproved, undefined);
  const why = await maybeAutoApprove(ctx, { ...dup, duplicateOf: undefined }, { ...v2, autoApprove: true });
  assert.deepEqual(why, { approved: true }, 'control: without the duplicate flag the same item would be approved');
  const check = await getProduct(ctx, r.productId); assert.equal(check.duplicateOf, first.id, 'the stored flag stays');
  r = await run(grp(VG2, 'Sneakers ₦12,000', 'sha-A-re2'));      // exact same post again: now an exact re-post of the flagged item
  assert.deepEqual([r.kind, r.productId], ['repost', dup.id]);

  // a genuinely different photo from the second vendor: no flag, auto-approved
  r = await run(grp(VG2, 'Sandals ₦8,000', 'sha-B'));
  assert.deepEqual([r.kind, r.autoApproved, r.duplicateOf], ['created', true, undefined]);

  // a failed download never stops ingest: the item is created without a fingerprint
  r = await processGroup(ctx, { ...grp(VG2, 'Bag ₦15,000', 'sha-missing'), media: [img('sha-missing')], items: [{ id: 'Gmissing', at: Date.now(), text: 'Bag ₦15,000', media: img('sha-missing') }] }, { download });
  assert.equal(r.kind, 'created'); const nohash = await getProduct(ctx, r.productId);
  assert.equal(nohash.phash, undefined); assert.equal(nohash.duplicateOf, undefined); assert.equal(nohash.status, 'queued', 'trusted vendor: still auto-approved');
  ok('ingest: same vendor’s re-upload = re-post (price history kept); another vendor’s copy = new item flagged as a possible duplicate and never auto-approved; different photos pass; a failed download never blocks ingest');
}

// ═══ G. the owner sees duplicates in the dashboard ═══════════════════════════
{
  const S = await shop(); const ctx = S.ctx;
  const files = { 'd1': PHOTO_B, 'd2': PHOTO_B, 'd3': PHOTO_C };       // d1 and d2 are the same picture
  setMediaDownloader(async (d) => files[d.directPath.slice(3)]);
  try {
    await addVendor(ctx, VG1, 'Shoe Plug'); await addVendor(ctx, VG2, 'Lagos Wholesale');
    const a = await processGroup(ctx, grp(VG1, 'Kettle ₦9,500', 'd1'), { download: async (d) => files[d.sha] });
    const { loadStoredMedia } = await import('../dist/core/mediaStore.js');
    const saved = await loadStoredMedia(ctx, a.productId, 1); assert.ok(saved[0] && saved[0].equals(PHOTO_B), 'the vendor photo is saved in the database when the item arrives');
    const b = await processGroup(ctx, grp(VG2, 'Kettle ₦9,000', 'd2'), { download: async (d) => files[d.sha] });
    await processGroup(ctx, grp(VG2, 'Blender ₦14,000', 'd3'), { download: async (d) => files[d.sha] });
    assert.equal(b.duplicateOf, a.productId);
    await sleep(1300); S.say('.menu'); await must(() => /Items/.test(S.last())); S.pick('📦 Items'); await must(() => /\*New items\*/.test(S.last()));
    assert.match(S.last(), /⚠️ ₦9,000 → ₦9,000 · Lagos Wholesale/, 'the duplicate item is marked in the list'); assert.match(S.last(), /⚠️ same photo as another item/);
    assert.doesNotMatch(S.last(), /⚠️ ₦14,000/, 'an unrelated item is not marked');
    S.say(new RegExp(`(\\d)️⃣\\s+\\*⚠️ ₦9,000`).exec(S.last())?.[1]); await must(() => /\\*What your customers will see:\\*/.test(S.last()));
    assert.match(S.last(), /⚠️ This photo looks the same as an item from \*Shoe Plug\* \(/);
    assert.match(S.last(), /Kettle ₦10,450|Kettle/, 'the item screen still shows the normal preview');
    S.say('0'); await sleep(1300);
    S.say('.menu'); await must(() => /Items/.test(S.last())); S.pick('📦 Items'); await must(() => /\*New items\*/.test(S.last()));
    assert.match(S.last(), /1️⃣  \*₦14,000 → ₦14,000 · Lagos Wholesale\*/); S.say('1'); await must(() => /\\*What your customers will see:\\*/.test(S.last()));
    assert.doesNotMatch(S.last(), /looks the same as an item/, 'a normal item has no duplicate warning');
    S.say('0');
  } finally {
    setMediaDownloader(null);
  }
  ok('dashboard: a possible duplicate is marked in the New items list and the item screen says which vendor’s item it looks like; normal items are unchanged');
}

// ═══ H. the logo screen in Settings ══════════════════════════════════════════
{
  const S = await shop(); const ctx = S.ctx;
  let current = LOGO;
  setMediaDownloader(async (d) => { if (d.directPath === '/p/logo') return current; throw new Error('no media'); });
  try {
    await sleep(1300); S.say('.menu'); await must(() => /Settings/.test(S.last())); S.pick('⚙️ Settings'); await must(() => /Auto-approve limit/.test(S.last()));
    assert.match(S.last(), /🖼️ Logo watermark: OFF/, 'the new option is in Settings');
    assert.match(S.last(), /1️⃣6️⃣\s+\*🖼️ Logo watermark: OFF/, 'appended last (option 16), so the earlier Settings numbers did not move');
    S.pick('🖼️ Logo watermark'); await must(() => /Logo watermark/.test(S.last()) && /Logo: none saved yet/.test(S.last()));
    assert.match(S.last(), /Watermark on photos: ⏸️ OFF/); assert.doesNotMatch(S.last(), /Watermark: (ON|OFF)/, 'no switch before a logo exists');

    S.pick('Send the logo photo'); await must(() => /Send your logo as a photo/.test(S.last()));
    S.say('cancel'); await must(() => /Cancelled\. Nothing was changed/.test(S.last())); assert.equal(await getLogo(ctx), null);

    S.pick('Send the logo photo'); await must(() => /Send your logo as a photo/.test(S.last()));
    S.img({ sha: 'logo-sha', directPath: '/p/nothing' });   // a photo that cannot be fetched: explained, nothing saved
    await must(() => S.recent(/could not fetch that photo/, 4)); assert.equal(await getLogo(ctx), null); assert.equal((await getSettings(ctx)).watermarkEnabled, false);
    assert.match(S.last(), /Logo: none saved yet/, 'the logo screen is shown again, still with no logo');
    S.say('0'); await sleep(60);

    // back in: add the logo properly (a valid image comes back from the download)
    await sleep(1300); S.say('.menu'); await must(() => /Settings/.test(S.last())); S.pick('⚙️ Settings'); await must(() => /Logo watermark/.test(S.last()));
    assert.match(S.last(), /🖼️ Logo watermark: OFF/);
    S.pick('🖼️ Logo watermark'); await must(() => /Send the logo photo/.test(S.last())); S.pick('Send the logo photo'); await must(() => /Send your logo as a photo/.test(S.last()));
    S.img({ sha: 'logo-sha', directPath: '/p/logo' });
    await must(() => /Logo saved \(120×60\) and the watermark is ON/.test(S.last()));
    assert.equal((await getSettings(ctx)).watermarkEnabled, true); assert.ok((await logoBuffer(ctx)).equals(LOGO));
    assert.match(S.last(), /Logo: ✅ saved \(120×60, PNG\)/); assert.match(S.last(), /Watermark on photos: ✅ ON/); assert.match(S.last(), /🖼️ Watermark: ON/);

    S.pick('🖼️ Watermark: ON'); await must(() => /Watermark OFF: photos go out untouched/.test(S.last())); assert.equal((await getSettings(ctx)).watermarkEnabled, false);
    S.pick('🖼️ Watermark: OFF'); await must(() => /Watermark ON: every photo you post gets your logo/.test(S.last())); assert.equal((await getSettings(ctx)).watermarkEnabled, true);

    // a broken image is refused in plain words
    current = Buffer.from('not an image'); S.pick('Change the logo photo'); await must(() => /Send your logo as a photo/.test(S.last())); S.img({ sha: 'bad', directPath: '/p/logo' });
    await must(() => /could not be read by the image library|not an image I can read/.test(S.last()) || S.recent(/Send a normal photo \(JPG or PNG\)/, 4));
    assert.ok((await logoBuffer(ctx)).equals(LOGO), 'the old logo is kept when a new one is unusable');

    S.pick('Remove the logo'); await must(() => /Logo removed and the watermark is OFF/.test(S.last()));
    assert.equal(await getLogo(ctx), null); assert.equal((await getSettings(ctx)).watermarkEnabled, false);
    S.say('0'); await sleep(60);

    await sleep(1300); S.say('.menu'); await must(() => /Settings/.test(S.last())); S.pick('⚙️ Settings'); await must(() => /\*Settings\*/.test(S.last()));
    assert.match(S.last(), /🖼️ Logo watermark: OFF/);
  } finally {
    setMediaDownloader(null);
  }
  ok('dashboard: Settings → Logo watermark (last option, earlier numbers unchanged): send a photo, on/off switch, replace/refuse a broken image, remove; cancelling or a failed download changes nothing');
}

console.log(`\n${passed} stage-8d checks passed`); process.exit(0);
