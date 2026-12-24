// Stage 7, part 1: payments and plan records, renewal reminders (once per threshold, quiet hours, failures, limits)
// and the admin's Billing screens. Fake sockets and a fake clock only.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';

for (const v of ['MONGO_URL', 'POSTGRES_URL', 'MYSQL_URL', 'DB_URL']) {
  if (process.env[v]) { console.error(`Refusing to run: ${v} is set. Unset all database env vars.`); process.exit(1); }
}
process.env.DOTENV_CONFIG_PATH = '/nonexistent.env';
rmSync('./data', { recursive: true, force: true });
Object.assign(process.env, { ADMIN_NUMBER: '2348012345678', COMMAND_COOLDOWN_MS: '1', TIMEZONE: 'Africa/Lagos', PLATFORM_NAME: 'Resella', RENEWAL_INFO: 'Pay to Zenith 0011223344, then reply here.' });

const { config } = await import('../dist/config.js');
const billing = await import('../dist/core/billing.js');
const rem = await import('../dist/core/reminders.js');
const { createTenant, getTenant, patchTenant, listTenants } = await import('../dist/store/tenants.js');
const { PluginHost } = await import('../dist/core/pluginHost.js');
const { TenantContext } = await import('../dist/core/tenantContext.js');
const bs = await import('../dist/ui/menuSession.js');
const corePlugin = (await import('../dist/plugins/core.js')).default;
const adminPlugin = (await import('../dist/plugins/admin.js')).default;

setInterval(() => {}, 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 2500) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (cond()) return true; await sleep(10); } return false; }
const must = async (cond, ms) => { if (!(await waitFor(cond, ms))) throw new Error(`timed out waiting for: ${cond.toString().slice(0, 150)}`); };
let passed = 0; const ok = (n) => { passed++; console.log('  ✓', n); };
const DAY = 86_400_000, HOUR = 3_600_000;
const T = Date.parse('2026-12-08T11:00:00+01:00');            // 11:00 in Lagos: outside quiet hours (21–8)

// ── fakes ───────────────────────────────────────────────────────────────────
function fakeSock(userId) {
  const em = new EventEmitter();
  const sock = { ev: { on: (e, f) => em.on(e, f), off: (e, f) => em.off(e, f), emit: (e, p) => em.emit(e, p), removeAllListeners: () => em.removeAllListeners() }, user: { id: userId }, sent: [], fail: null,
    async sendMessage(jid, content, opts) { if (sock.fail) throw new Error(sock.fail); const key = { id: `OUT${sock.sent.length + 1}`, remoteJid: jid, fromMe: true }; sock.sent.push({ jid, content, opts, key }); return { key, message: content }; } };
  return sock;
}
let seq = 0;
const msg = ({ chat, text, fromMe = false }) => ({ key: { id: `M${++seq}`, remoteJid: chat, fromMe }, message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'Admin' });
const up = (sock, messages) => sock.ev.emit('messages.upsert', { messages, type: 'notify' });
const online = (tenant, sock) => { const c = new TenantContext(tenant); c.attach(sock); c.markOnline(); return c; };
const lastText = (s) => s.sent.at(-1)?.content?.text ?? '';
const started = [];
const mkSessions = (list = []) => ({ start: async (t) => { started.push(t); return {}; }, stop: async () => {}, halt: async () => {}, get: () => undefined, list: () => list });

let n = 0;
const mk = async (over = {}) => { const id = `c${++n}`; await createTenant({ id, number: `234700${String(n).padStart(7, '0')}`, label: over.label }); const { label, ...rest } = over; await patchTenant(id, { status: 'active', plan: 'trial', ...rest }); return id; };
const pauseAll = async () => { for (const t of await listTenants()) await patchTenant(t.id, { status: 'paused' }); };   // paused customers get no reminders: isolates each scenario

// ═══ A. payments ═════════════════════════════════════════════════════════════
{
  const sessions = mkSessions();
  const id = await mk({ label: 'Acme Home', expiresAt: T + 5 * DAY });
  const t = await getTenant(id);
  const r = await billing.recordPayment(sessions, t, { amount: 15000, days: 30, note: '  transfer ref 991  ' }, T);
  assert.equal(r.expiresAt, T + 35 * DAY, 'an active plan keeps its end date and adds on top');
  const after = await getTenant(id); assert.equal(after.plan, 'monthly'); assert.equal(after.expiresAt, T + 35 * DAY);
  assert.deepEqual([r.payment.amount, r.payment.days, r.payment.note, r.payment.tenantId], [15000, 30, 'transfer ref 991', id]);
  // a lapsed customer restarts from NOW and their session starts at once
  const lapsed = await mk({ status: 'expired', expiresAt: T - 20 * DAY }); started.length = 0;
  const r2 = await billing.recordPayment(sessions, await getTenant(lapsed), { amount: 15000, days: 30 }, T + 1000);
  assert.equal(r2.expiresAt, T + 1000 + 30 * DAY); assert.equal(r2.wasExpired, true); assert.equal(started.at(-1).id, lapsed); assert.equal((await getTenant(lapsed)).status, 'active');
  // list, newest first, per customer
  await billing.recordPayment(sessions, await getTenant(id), { amount: 7500, days: 15 }, T + 2000);
  assert.deepEqual((await billing.listPayments(id)).map((p) => p.amount), [7500, 15000]); assert.equal((await billing.listPayments()).length, 3);
  // bad input records nothing
  const before = (await billing.listPayments()).length;
  for (const bad of [{ amount: 0, days: 30 }, { amount: -5, days: 30 }, { amount: 100, days: 0 }, { amount: 100, days: 2.5 }, { amount: 100, days: 4000 }, { amount: 2e9, days: 30 }]) await assert.rejects(billing.recordPayment(sessions, await getTenant(id), bad, T), /amount|days/);
  assert.equal((await billing.listPayments()).length, before);
  assert.equal(billing.timeLeft({ expiresAt: T + 3 * DAY + HOUR }, T), '3 days left'); assert.equal(billing.timeLeft({ expiresAt: T - 2 * DAY - HOUR }, T), 'ended 2 days ago'); assert.equal(billing.timeLeft({ expiresAt: null }, T), 'no expiry');
  ok('payments: recorded and listed newest first; an active plan adds on top, a lapsed one restarts from now and starts; the first payment makes it monthly; bad amounts/days record nothing');
}

// ═══ B. the reminder rules (pure) ════════════════════════════════════════════
{
  const tn = (over) => ({ id: 'x', number: '2347111111111', status: 'active', plan: 'trial', createdAt: 0, sudo: [], ...over });
  const d = (t) => { const x = rem.dueReminder(t, T); return x && [x.key, x.mark.join('+'), x.silent]; };
  assert.equal(d(tn({ expiresAt: T + 10 * DAY })), null, 'far away: nothing yet');
  assert.deepEqual(d(tn({ expiresAt: T + 3 * DAY })), ['3d', '3d', false], 'exactly 3 days left');
  assert.deepEqual(d(tn({ expiresAt: T + 2.5 * DAY })), ['3d', '3d', false]);
  assert.deepEqual(d(tn({ expiresAt: T + 20 * HOUR })), ['1d', '3d+1d', false], 'first seen with under a day left: only the 1-day note, and the 3-day one is never sent late');
  assert.deepEqual(d(tn({ expiresAt: T - DAY })), ['expired', '3d+1d+expired', false]);
  assert.deepEqual(d(tn({ expiresAt: T - 10 * DAY })), ['expired', '3d+1d+expired', true], 'ended long ago: recorded, not sent');
  assert.equal(d(tn({ expiresAt: null })), null, 'no end date');
  assert.equal(d(tn({ expiresAt: T + DAY, status: 'paused' })), null, 'paused on purpose');
  assert.equal(d(tn({ expiresAt: T + DAY, number: config.adminNumber })), null, 'never the control tenant');
  assert.equal(d(tn({ expiresAt: T + 2 * DAY, reminded: { for: T + 2 * DAY, sent: ['3d'] } })), null, 'already sent for this end date');
  assert.deepEqual(d(tn({ expiresAt: T + 2 * DAY, reminded: { for: T + 99 * DAY, sent: ['3d', '1d', 'expired'] } })), ['3d', '3d', false], 'markers from an OLD end date do not count: a payment starts a fresh set');
  const text3 = rem.reminderText(tn({ label: 'Acme Home', expiresAt: T + 3 * DAY }), '3d');
  assert.match(text3, /^Hi Acme Home!/); assert.match(text3, /Resella plan runs until \*\d+ \w+ 2026\*, 3 days from now/); assert.match(text3, /Pay to Zenith 0011223344/);
  assert.match(rem.reminderText(tn({ expiresAt: T + DAY }), '1d'), /ends \*tomorrow\*/); assert.match(rem.reminderText(tn({ expiresAt: T - DAY }), 'expired'), /stopped posting and answering customers/);
  ok('reminder rules: 3 days, 1 day, ended; the tightest applies, nothing is sent late or twice, old end dates are only recorded; paused, control and no-expiry customers are never messaged');
}

// ═══ C. running the reminders ════════════════════════════════════════════════
const mkDeps = (now, extra = {}) => { const log = { sent: [], notes: [] }; return { log, deps: { now, sleep: async () => {}, gapMs: 0, send: async (t, text) => { log.sent.push([t.id, text]); return 'sent'; }, notify: async (x) => { log.notes.push(x); return true; }, ...extra } }; };
{ // one customer per situation
  await pauseAll();
  const a = await mk({ label: 'Alpha', expiresAt: T + 2.5 * DAY }), b = await mk({ expiresAt: T + 20 * HOUR }), c = await mk({ expiresAt: T - DAY }), d = await mk({ expiresAt: T - 10 * DAY, status: 'expired' });
  const e = await mk({ expiresAt: T + DAY, status: 'paused' }), f = await mk({ expiresAt: null }), g = await mk({ expiresAt: T + 10 * DAY });
  const { log, deps } = mkDeps(T);
  const r1 = await rem.runReminders(mkSessions(), deps);
  assert.deepEqual(r1.sent, [{ id: c, key: 'expired' }, { id: b, key: '1d' }, { id: a, key: '3d' }], 'most urgent first; paused / no-expiry / far-away are left alone');
  assert.equal(r1.silent, 1, 'the long-ago ending was only recorded'); assert.deepEqual(log.sent.map((x) => x[0]), [c, b, a]);
  assert.match(log.notes[0], new RegExp(`Renewal reminders sent: ${c} \\(plan ended\\), ${b} \\(1 day left\\), ${a} \\(3 days left\\)`));
  // idempotent: the same moment, an hour later, six hours later: nothing again
  for (const dt of [0, HOUR, 6 * HOUR]) { const m = mkDeps(T + dt); const r = await rem.runReminders(mkSessions(), m.deps); assert.equal(r.sent.length, 0, `+${dt}ms`); assert.equal(m.log.sent.length, 0); }
  // time passes: customer a drops under a day: ONE more note, then nothing
  const m1 = mkDeps(T + 1.9 * DAY); const r2 = await rem.runReminders(mkSessions(), m1.deps);
  assert.deepEqual(r2.sent.filter((s) => s.id === a), [{ id: a, key: '1d' }]);
  assert.equal((await rem.runReminders(mkSessions(), mkDeps(T + 1.95 * DAY).deps)).sent.filter((s) => s.id === a).length, 0);
  // the customer pays: a new end date, so the notes start afresh (3 days before THAT date)
  await billing.recordPayment(mkSessions(), await getTenant(a), { amount: 15000, days: 30 }, T + 1.95 * DAY);
  assert.equal((await rem.runReminders(mkSessions(), mkDeps(T + 2 * DAY).deps)).sent.filter((s) => s.id === a).length, 0, 'paid: nothing due');
  const later = (await getTenant(a)).expiresAt - 2.5 * DAY;      // daytime: the plan ends at 23:00, so 2.5 days before is 11:00
  assert.deepEqual((await rem.runReminders(mkSessions(), mkDeps(later).deps)).sent.filter((s) => s.id === a), [{ id: a, key: '3d' }], 'the next period gets its own 3-day note');
  ok('running reminders: urgent first, each customer once per threshold, quiet in between, a payment starts a fresh set; the admin gets one digest');
}
{ // quiet hours, switch, offline control, limits
  await pauseAll();
  const a = await mk({ expiresAt: T + 2 * DAY });
  const night = Date.parse('2026-12-08T22:30:00+01:00'), early = Date.parse('2026-12-09T06:00:00+01:00');
  for (const when of [night, early]) { const m = mkDeps(when); const r = await rem.runReminders(mkSessions(), m.deps); assert.equal(r.skipped, 'quiet'); assert.equal(m.log.sent.length, 0); }
  assert.equal((await getTenant(a)).reminded, undefined, 'a quiet-hours run records nothing: the note goes out in the morning');
  config.remindersEnabled = false; assert.equal((await rem.runReminders(mkSessions(), mkDeps(T).deps)).skipped, 'off'); config.remindersEnabled = true;
  const off = mkDeps(T, { send: async () => 'offline' }); const ro = await rem.runReminders(mkSessions(), off.deps);
  assert.equal(ro.skipped, 'offline'); assert.equal((await getTenant(a)).reminded, undefined, 'control session down: nothing recorded, so it is tried again');
  const ok2 = await rem.runReminders(mkSessions(), mkDeps(T).deps); assert.equal(ok2.sent.length, 1);
  // at most 5 per run, the rest next run
  await pauseAll(); for (let i = 0; i < 7; i++) await mk({ expiresAt: T + (2 + i / 100) * DAY });
  const s1 = await rem.runReminders(mkSessions(), mkDeps(T).deps); assert.equal(s1.sent.length, 5);
  const s2 = await rem.runReminders(mkSessions(), mkDeps(T + 15 * 60_000).deps); assert.equal(s2.sent.length, 2);
  assert.equal((await rem.runReminders(mkSessions(), mkDeps(T + 30 * 60_000).deps)).sent.length, 0);
  ok('reminders wait for the morning (nothing recorded), obey REMINDERS=off, retry when the control session is down, and send at most 5 per run');
}
{ // a number that cannot be messaged
  await pauseAll(); const a = await mk({ label: 'Broken', expiresAt: T + 2 * DAY });
  const failing = (now) => mkDeps(now, { send: async () => 'failed' });
  const f1 = failing(T); const r1 = await rem.runReminders(mkSessions(), f1.deps); assert.deepEqual(r1.failed, [`${a} (will retry)`]); assert.equal((await getTenant(a)).reminded.fails, 1);
  assert.match(f1.log.notes[0], /not delivered/);
  const r2 = await rem.runReminders(mkSessions(), failing(T + HOUR).deps); assert.deepEqual(r2.failed, [`${a} (will retry)`]);
  const r3 = await rem.runReminders(mkSessions(), failing(T + 2 * HOUR).deps); assert.deepEqual(r3.failed, [`${a} (gave up after 3 tries)`]);
  const r4 = await rem.runReminders(mkSessions(), mkDeps(T + 3 * HOUR).deps); assert.equal(r4.sent.length, 0, 'after giving up it stops trying for this end date');
  ok('a failing number is retried twice, then given up on with a note to the admin: no endless retries');
}
{ // the real path: from the control tenant's socket
  await pauseAll(); const a = await mk({ label: 'Real Path', expiresAt: T + 2 * DAY });
  const sock = fakeSock(`${config.adminNumber}:3@s.whatsapp.net`); const ctl = online({ id: 'ctl', number: config.adminNumber, status: 'active', plan: 'admin', expiresAt: null, createdAt: 0, sudo: [] }, sock);
  const sessions = { ...mkSessions([ctl]) };
  const r = await rem.runReminders(sessions, { now: T, sleep: async () => {}, gapMs: 0 });
  assert.equal(r.sent.length, 1);
  const custJid = `${(await getTenant(a)).number}@s.whatsapp.net`; const toCustomer = sock.sent.find((x) => x.jid === custJid); assert.ok(toCustomer, 'sent from the control tenant to the customer’s own number');
  assert.match(toCustomer.content.text, /^Hi Real Path!/); assert.ok(sock.sent.some((x) => x.jid === `${config.adminNumber}@s.whatsapp.net` && /Renewal reminders sent/.test(x.content.text)), 'the admin’s digest arrives in their own chat');
  sock.fail = 'not on whatsapp'; await patchTenant(a, { reminded: undefined, expiresAt: T + 2 * DAY + 1 });
  const bad = await rem.runReminders(sessions, { now: T, sleep: async () => {}, gapMs: 0, notify: async () => true }); assert.equal(bad.failed.length, 1);
  assert.equal((await rem.runReminders(mkSessions([]), { now: T, sleep: async () => {}, gapMs: 0 })).skipped, 'offline', 'no control session online');
  ok('the real send path: reminder goes from the control tenant to the customer’s number, the digest to the admin’s chat; a send error is reported, an offline control session is waited out');
}

// ═══ D. the admin's screens and commands ═════════════════════════════════════
{
  await pauseAll();
  const CTL = config.adminNumber; const asock = fakeSock(`${CTL}:5@s.whatsapp.net`);
  await createTenant({ id: 'ctlx', number: CTL }); await patchTenant('ctlx', { status: 'active', plan: 'admin' });
  const actl = online({ id: 'ctlx', number: CTL, status: 'active', plan: 'admin', expiresAt: null, createdAt: 0, sudo: [] }, asock);
  const ah = new PluginHost({ sessions: { ...mkSessions([actl]), get: (id) => (id === 'ctlx' ? actl : undefined) } });
  [corePlugin, adminPlugin].forEach((p) => ah.register(p)); ah.onSocket(actl, asock); bs.registerPromptListener(asock);
  const chat = `${CTL}@s.whatsapp.net`; const say = (t) => up(asock, [msg({ chat, fromMe: true, text: t })]);
  const soon = await mk({ label: 'Soonest', expiresAt: Date.now() + 2 * DAY }), gone = await mk({ label: 'Gone Ltd', status: 'expired', expiresAt: Date.now() - 4 * DAY });
  await sleep(30);
  say('.admin pay nobody 5000'); await must(() => /Admin/.test(lastText(asock))); // unknown id: help text
  await sleep(600); say(`.admin pay ${soon} 15,000 30 transfer ref 123`); await must(() => /Recorded ₦15,000/.test(lastText(asock)) && /Extended by 30 days/.test(lastText(asock)));
  const p = (await billing.listPayments(soon))[0]; assert.deepEqual([p.amount, p.days, p.note], [15000, 30, 'transfer ref 123']); assert.equal((await getTenant(soon)).plan, 'monthly');
  await sleep(600); say(`.admin pay ${soon} 0`); await must(() => /\.admin pay <id>/.test(lastText(asock)));
  await sleep(600); say('.admin billing'); await must(() => /Billing/.test(lastText(asock)) && new RegExp(gone).test(lastText(asock)));
  assert.match(lastText(asock), /received in 30 days/); assert.match(lastText(asock), /Lapsed:/); assert.match(lastText(asock), new RegExp(`${gone}: ended 4 days ago`));
  // the menu: Home → Billing → a customer → Record payment
  await sleep(600); say('.admin'); await must(() => /Admin/.test(lastText(asock)) && /Billing/.test(lastText(asock)));
  const billingNo = /(\d)️⃣\s+\*💰 Billing\*/.exec(lastText(asock))?.[1]; assert.equal(billingNo, '4', 'Billing sits after System; Customers (1) and Add customer (2) keep their numbers');
  say(billingNo); await must(() => /Pick a customer to record a payment/.test(lastText(asock)) && /Gone Ltd/.test(lastText(asock)));
  const goneNo = new RegExp(`(\\d)️⃣\\s+\\*Gone Ltd`).exec(lastText(asock))?.[1]; say(goneNo); await must(() => /Number: 2347/.test(lastText(asock)) && /Plan: trial/.test(lastText(asock)));
  const payNo = /(\d)️⃣\s+\*💳 Record payment\*/.exec(lastText(asock))?.[1]; assert.ok(payNo, 'a Record payment option is on the customer screen');
  started.length = 0;
  say(payNo); await must(() => /Amount received from Gone Ltd/.test(lastText(asock))); say('12000'); await must(() => /Days it buys/.test(lastText(asock))); say('30'); await must(() => /note/i.test(lastText(asock))); say('-');
  await must(() => /Recorded ₦12,000 from Gone Ltd/.test(lastText(asock)) && /starting now/.test(lastText(asock)));
  assert.equal((await getTenant(gone)).status, 'active'); assert.equal(started.at(-1).id, gone); assert.equal((await billing.listPayments(gone))[0].note, '');
  say('0'); await sleep(40);
  const ov = await billing.billingOverview(); assert.ok(ov.paid30 >= 27000 && ov.payments30 >= 2); assert.ok(!ov.lapsed.some((t) => t.id === gone));
  ok('admin: .admin pay / .admin billing, Billing screen and the customer’s Record payment flow (amount → days → note) record the payment, extend and restart; existing menu numbers unchanged');
}

console.log(`\n${passed} stage-7 (part 1) checks passed`); process.exit(0);
