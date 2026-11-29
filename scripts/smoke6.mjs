// Picking vendor groups from your own group list (vendors lock their groups, so typing a command
// there is impossible): the group list, the picker screens, hints, and the .source/.target commands.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';

for (const v of ['MONGO_URL', 'POSTGRES_URL', 'MYSQL_URL', 'DB_URL']) {
  if (process.env[v]) { console.error(`Refusing to run: ${v} is set. Unset all database env vars.`); process.exit(1); }
}
process.env.DOTENV_CONFIG_PATH = '/nonexistent.env';
rmSync('./data', { recursive: true, force: true });
Object.assign(process.env, { ADMIN_NUMBER: '2348012345678', COMMAND_COOLDOWN_MS: '1', TIMEZONE: 'Africa/Lagos' });

const grp = await import('../dist/core/groups.js');
const hints = await import('../dist/core/groupHints.js');
const { PluginHost } = await import('../dist/core/pluginHost.js');
const { TenantContext } = await import('../dist/core/tenantContext.js');
const { listVendors, getVendor } = await import('../dist/core/vendors.js');
const { listTargets, addTarget } = await import('../dist/core/targets.js');
const bs = await import('../dist/ui/menuSession.js');
const corePlugin = (await import('../dist/plugins/core.js')).default;
const menuPlugin = (await import('../dist/plugins/menu.js')).default;
const ingestPlugin = (await import('../dist/plugins/ingest.js')).default;
const publishPlugin = (await import('../dist/plugins/publish.js')).default;

setInterval(() => {}, 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 2500) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (cond()) return true; await sleep(10); } return false; }
const must = async (cond, ms) => { if (!(await waitFor(cond, ms))) throw new Error(`timed out waiting for: ${cond.toString().slice(0, 150)}`); };
let passed = 0; const ok = (n) => { passed++; console.log('  ✓', n); };

const RES = '2348022222222', RESLID = '99887766';
let seq = 0;
const msg = ({ id, chat, text, from, fromMe = false, extra }) => ({ key: { id: id ?? `M${++seq}`, remoteJid: chat, fromMe, participant: from }, message: extra ?? { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'V' });
const up = (sock, messages, type = 'notify') => sock.ev.emit('messages.upsert', { messages, type });
const ME = `${RES}@s.whatsapp.net`;
const part = (jid, admin) => ({ id: jid, admin: admin ? 'admin' : null });

// the reseller's groups: locked vendor groups (reseller not an admin), their own buyer group, a locked group they admin
const GROUPS = {
  'kw@g.us': { id: 'kw@g.us', subject: 'Kitchen Wholesale', announce: true, size: 120, participants: [part('2347011111111@s.whatsapp.net', true), part(ME, false)] },
  'gh@g.us': { id: 'gh@g.us', subject: 'Gadgets Hub', announce: true, size: 300, participants: [part('2347022222222@s.whatsapp.net', true), { id: `${RESLID}@lid`, phoneNumber: ME, admin: null }] },
  'fv@g.us': { id: 'fv@g.us', subject: 'Fashion Vendor', announce: true, size: 80, participants: [part('2347033333333@s.whatsapp.net', true)] },
  'lb@g.us': { id: 'lb@g.us', subject: 'Lagos Buyers', announce: false, size: 45, participants: [part(ME, true)] },
  'mt@g.us': { id: 'mt@g.us', subject: 'My Team', announce: true, size: 5, participants: [{ id: `${RESLID}@lid`, admin: 'superadmin' }] },
};
function fakeSock(groups = GROUPS, counter = { n: 0 }) {
  const em = new EventEmitter();
  const sock = { ev: { on: (e, f) => em.on(e, f), off: (e, f) => em.off(e, f), emit: (e, p) => em.emit(e, p), removeAllListeners: () => em.removeAllListeners() },
    user: { id: `${RES}:3@s.whatsapp.net`, lid: `${RESLID}:3@lid` }, sent: [],
    groupFetchAllParticipating: async () => { counter.n++; return groups; },
    async sendMessage(jid, content, opts) { const key = { id: `OUT${sock.sent.length + 1}`, remoteJid: jid, fromMe: true }; sock.sent.push({ jid, content, opts, key }); return { key, message: content }; } };
  return sock;
}
let tn = 0;
async function shop(groups = GROUPS, counter) {
  const n = ++tn; const sock = fakeSock(groups, counter);
  const ctx = new TenantContext({ id: `pk${n}`, number: RES, status: 'active', plan: 't', expiresAt: null, createdAt: 0, sudo: [] }); ctx.attach(sock); ctx.markOnline();
  const host = new PluginHost({ sessions: { start: async () => ({}), stop: async () => {}, halt: async () => {}, get: () => undefined, list: () => [] } });
  [corePlugin, menuPlugin, { ...ingestPlugin, schedules: [] }, { ...publishPlugin, schedules: [] }].forEach((p) => host.register(p));
  host.onSocket(ctx, sock); bs.registerPromptListener(sock);
  const say = (t, chat = ME) => up(sock, [msg({ chat, fromMe: true, text: t })]);
  return { sock, ctx, host, say, last: () => sock.sent.at(-1)?.content?.text ?? '' };
}

// ═══ A. the group list ═══════════════════════════════════════════════════════
{
  const counter = { n: 0 }; const S = await shop(GROUPS, counter);
  const list = await grp.listMyGroups(S.ctx); const by = Object.fromEntries(list.map((g) => [g.name, g]));
  assert.deepEqual([by['Kitchen Wholesale'].locked, by['Kitchen Wholesale'].iAmAdmin, by['Kitchen Wholesale'].likelyVendor, by['Kitchen Wholesale'].cannotPost], [true, false, true, true]);
  assert.equal(by['Gadgets Hub'].iAmAdmin, false, 'found via phoneNumber although the id is a lid'); assert.equal(by['Gadgets Hub'].likelyVendor, true);
  assert.equal(by['Fashion Vendor'].likelyVendor, true);
  assert.deepEqual([by['Lagos Buyers'].locked, by['Lagos Buyers'].likelyVendor, by['Lagos Buyers'].cannotPost], [false, false, false]);
  assert.deepEqual([by['My Team'].locked, by['My Team'].iAmAdmin, by['My Team'].likelyVendor], [true, true, false], 'admin recognised through the lid');
  assert.equal(by['Kitchen Wholesale'].size, 120); assert.ok(!('participants' in by['Kitchen Wholesale']), 'member lists are not kept');
  await grp.listMyGroups(S.ctx); assert.equal(counter.n, 1, 'cached for 5 minutes');
  await grp.listMyGroups(S.ctx, { refresh: true }); assert.equal(counter.n, 2);
  assert.deepEqual(grp.matchGroups(list, 'KITCHEN').map((g) => g.name), ['Kitchen Wholesale']); assert.equal(grp.matchGroups(list, '').length, 5);
  const slow = await shop(); slow.sock.groupFetchAllParticipating = () => new Promise(() => {});
  await assert.rejects(grp.listMyGroups(slow.ctx, { timeoutMs: 30 }), /timed out after 30ms/);
  ok('group list: locked + not admin = a vendor you cannot post in; admin found through phone number or lid; no member lists kept; cached; a slow WhatsApp call times out');
}

// ═══ B. hints ════════════════════════════════════════════════════════════════
{
  const S = await shop();
  hints.noteHint(S.ctx, 'gh@g.us'); hints.noteHint(S.ctx, 'gh@g.us'); hints.noteHint(S.ctx, 'kw@g.us');
  assert.equal((await hints.getHints(S.ctx)).get('gh@g.us').n, 2);                   // counted before any write
  await hints.flushHints(S.ctx); hints.noteHint(S.ctx, 'gh@g.us');
  assert.equal((await hints.getHints(S.ctx)).get('gh@g.us').n, 3);                   // stored + still-pending
  // the ingest hook records priced photos from groups that are not sources, and nothing else
  const photo = (caption) => ({ imageMessage: { mimetype: 'image/jpeg', fileSha256: Buffer.from('x'), mediaKey: Buffer.from('k'), directPath: '/p', url: 'u', fileLength: 10, ...(caption ? { caption } : {}) } });
  const before = (await hints.getHints(S.ctx)).get('fv@g.us')?.n ?? 0;
  up(S.sock, [msg({ chat: 'fv@g.us', from: '2347033333333@s.whatsapp.net', extra: photo('Kettle 8,000') })]);
  up(S.sock, [msg({ chat: 'fv@g.us', from: '2347033333333@s.whatsapp.net', extra: photo('nice day everyone') })]);   // no price
  up(S.sock, [msg({ chat: 'fv@g.us', from: '2347033333333@s.whatsapp.net', text: 'Kettle 8,000' })]);              // no photo
  await sleep(120);
  assert.equal((await hints.getHints(S.ctx)).get('fv@g.us').n, before + 1);
  ok('hints: groups that post priced photos are counted (counters only), merged with what is already stored');
}

// ═══ C. the picker, adding vendor groups from .menu ══════════════════════════
{
  const S = await shop();
  // the pick: Gadgets Hub has been seen posting priced photos, so it leads the locked groups
  hints.noteHint(S.ctx, 'gh@g.us');
  S.say('.menu'); await must(() => /Reseller dashboard/.test(S.last()));
  S.say('4'); await must(() => /\*Vendor groups\*/.test(S.last()) && /Most vendor groups are locked/.test(S.last()));
  assert.match(S.last(), /1️⃣  \*➕ Add vendor groups\*/);
  S.say('1'); await must(() => /\*Add vendor groups\*/.test(S.last()));
  const t = S.last();
  assert.match(t, /5 groups · page 1 of 1/); assert.match(t, /🔒 = only admins can post there/);
  assert.match(t, /1️⃣  \*🔒 Gadgets Hub\*\n {5}300 members · only admins post · 📦 1 priced post seen/);
  assert.match(t, /2️⃣  \*🔒 Fashion Vendor\*/); assert.match(t, /3️⃣  \*🔒 Kitchen Wholesale\*/); assert.match(t, /4️⃣  \*Lagos Buyers\*/); assert.match(t, /5️⃣  \*🔒 My Team\*/);   // locked vendors first, your own groups after
  S.say('2'); await must(() => /✅ Added “Fashion Vendor”/.test(S.last()));
  assert.equal((await getVendor(S.ctx, 'fv@g.us')).name, 'Fashion Vendor');
  assert.match(S.last(), /\*🔒 Fashion Vendor ✅\*\n {5}80 members · only admins post · ✅ already added/);
  S.say('2'); await must(() => /already a vendor source/.test(S.last()));
  await addTarget(S.ctx, 'lb@g.us', 'Lagos Buyers');
  S.say('4'); await must(() => /one of your posting groups, so it can’t also be a vendor source/.test(S.last()));
  assert.equal((await listVendors(S.ctx)).length, 1);
  ok('picker (vendors): locked groups come first, most active first; one tap adds a vendor with nothing typed in its group; already-added and posting groups are refused');

  // search, then clear
  const searchNo = (S.last().match(/(\d+)️⃣  \*🔎 Search by name\*/) ?? [])[1] ?? '8';
  const nums = [...S.last().matchAll(/(\d)️⃣  \*([^*]+)\*/g)].map((m) => [m[1], m[2]]);
  const searchKey = nums.find(([, l]) => /Search by name/.test(l))[0];
  S.say(searchKey); await must(() => /Type part of the group’s name/.test(S.last()));
  S.say('kitch'); await must(() => /1 group matching “kitch” · page 1 of 1/.test(S.last()));
  assert.match(S.last(), /1️⃣  \*🔒 Kitchen Wholesale\*/); assert.ok(!/Gadgets Hub/.test(S.last()));
  assert.match(S.last(), /Clear search/);
  S.say('1'); await must(() => /✅ Added “Kitchen Wholesale”/.test(S.last()));
  assert.deepEqual((await listVendors(S.ctx)).map((v) => v.name).sort(), ['Fashion Vendor', 'Kitchen Wholesale']);
  S.say('0'); await sleep(40);
  ok('picker: search by name filters the list; the filtered pick is added');
}

// pagination with many groups
{
  const many = {}; for (let i = 1; i <= 12; i++) many[`g${i}@g.us`] = { id: `g${i}@g.us`, subject: `Vendor ${String(i).padStart(2, '0')}`, announce: true, size: 10, participants: [] };
  const S = await shop(many);
  S.say('.menu'); await must(() => /Reseller dashboard/.test(S.last())); S.say('4'); await must(() => /\*Vendor groups\*/.test(S.last())); S.say('1');
  await must(() => /12 groups · page 1 of 2/.test(S.last()));
  assert.match(S.last(), /7️⃣  \*🔒 Vendor 07\*/); assert.ok(!/Vendor 08/.test(S.last()));
  const next = [...S.last().matchAll(/(\d)️⃣  \*([^*]+)\*/g)].find((m) => /Next page/.test(m[2]))[1];
  S.say(next); await must(() => /page 2 of 2/.test(S.last())); assert.match(S.last(), /1️⃣  \*🔒 Vendor 08\*/); assert.match(S.last(), /5️⃣  \*🔒 Vendor 12\*/);
  S.say('5'); await must(() => /✅ Added “Vendor 12”/.test(S.last())); S.say('0'); await sleep(40);
  ok('picker: 12 groups page 7 at a time, and a pick on page 2 is added');
}

// ═══ D. the picker for posting groups ════════════════════════════════════════
{
  const S = await shop();
  S.say('.menu'); await must(() => /Reseller dashboard/.test(S.last())); S.say('2'); await must(() => /\*Posting\*/.test(S.last()));
  S.say('2'); await must(() => /\*Groups to post to\*/.test(S.last()) && /Choose ➕ Add groups/.test(S.last()));
  S.say('1'); await must(() => /\*Add groups to post to\*/.test(S.last()));
  const t = S.last();
  assert.match(t, /1️⃣  \*Lagos Buyers\*/); assert.match(t, /2️⃣  \*🔒 My Team\*\n {5}5 members · only admins post \(you are one\)/);   // groups you can post in come first
  const idx = (name) => [...t.matchAll(/(\d)️⃣  \*([^*]+)\*/g)].find((m) => m[2].includes(name))[1];
  S.say(idx('Kitchen Wholesale')); await must(() => /Only admins can post in “Kitchen Wholesale” and you aren’t one/.test(S.last()));
  assert.equal((await listTargets(S.ctx)).length, 0);
  S.say('1'); await must(() => /✅ I’ll post approved items to “Lagos Buyers”/.test(S.last()));
  S.say('2'); await must(() => /✅ I’ll post approved items to “My Team”/.test(S.last()));                                                    // locked, but you are an admin there
  assert.deepEqual((await listTargets(S.ctx)).map((x) => x.name).sort(), ['Lagos Buyers', 'My Team']);
  S.say('0'); await sleep(40);
  ok('picker (posting groups): groups you can post in lead; a locked group you are not admin of is refused with the reason; a locked group you admin is allowed');
}

// ═══ E. .source / .target from anywhere ══════════════════════════════════════
{
  const S = await shop(); const cd = () => sleep(1600);
  S.say('.source add kitchen'); await must(() => /✅ Added “Kitchen Wholesale”/.test(S.last())); assert.equal(S.sock.sent.at(-1).jid, ME);
  await cd(); S.say('.source add zzz'); await must(() => /None of your groups has “zzz” in its name/.test(S.last()));
  await cd(); S.say('.source add o'); await must(() => /\*Add vendor groups\*/.test(S.last()) && /groups matching “o”/.test(S.last()));   // several match: opens the list filtered
  S.say('0'); await sleep(60);
  await cd(); S.say('.source add'); await must(() => /5 groups · page 1 of 1/.test(S.last())); S.say('0'); await sleep(60);
  await cd(); S.say('.target add buyers'); await must(() => /✅ I’ll post approved items to “Lagos Buyers”/.test(S.last()));
  await cd(); S.say('.target add Fashion'); await must(() => /Only admins can post in “Fashion Vendor”/.test(S.last()));
  await cd(); S.say('.target add kitchen'); await must(() => /one of your vendor sources, so I won’t post into it/.test(S.last()));
  await cd(); S.say('.source add', 'lb@g.us'); await must(() => /one of your posting groups, so it can’t also be a vendor source/.test(S.last()));   // typed inside a posting group
  assert.deepEqual((await listVendors(S.ctx)).map((v) => v.name), ['Kitchen Wholesale']); assert.deepEqual((await listTargets(S.ctx)).map((x) => x.name), ['Lagos Buyers']);
  ok('.source add <name> / .target add <name> from your own chat: one match is added at once, none is explained, several open the filtered list; the same safety rules apply');
}

console.log(`\n${passed} group-picker checks passed`);
process.exit(0);
