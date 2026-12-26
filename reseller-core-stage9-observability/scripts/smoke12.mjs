// Deleting a customer and everything stored about them: the table list can't go stale, the purge is complete,
// verified and isolated, the WhatsApp device is signed out, and the admin flows ask for a deliberate confirmation.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

for (const v of ['MONGO_URL', 'POSTGRES_URL', 'MYSQL_URL', 'DB_URL']) {
  if (process.env[v]) { console.error(`Refusing to run: ${v} is set. Unset all database env vars.`); process.exit(1); }
}
process.env.DOTENV_CONFIG_PATH = '/nonexistent.env';
rmSync('./data', { recursive: true, force: true });
Object.assign(process.env, { ADMIN_NUMBER: '2348012345678', COMMAND_COOLDOWN_MS: '1', TIMEZONE: 'Africa/Lagos' });

const { config } = await import('../dist/config.js');
const { TENANT_NAMESPACES, purgeTenantData } = await import('../dist/core/purge.js');
const { deleteCustomer } = await import('../dist/core/deleteCustomer.js');
const { SessionManager } = await import('../dist/core/sessionManager.js');
const billing = await import('../dist/core/billing.js');
const { createTenant, getTenant, patchTenant, listTenants } = await import('../dist/store/tenants.js');
const { tenantStore } = await import('../dist/store/tenantStore.js');
const { getAdapter } = await import('../dist/store/pluginStore.js');
const { PluginHost } = await import('../dist/core/pluginHost.js');
const { TenantContext } = await import('../dist/core/tenantContext.js');
const bs = await import('../dist/ui/menuSession.js');
const corePlugin = (await import('../dist/plugins/core.js')).default;
const adminPlugin = (await import('../dist/plugins/admin.js')).default;

setInterval(() => {}, 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 2500) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (cond()) return true; await sleep(10); } return false; }
const must = async (cond, ms = 6000) => { if (!(await waitFor(cond, ms))) throw new Error(`timed out waiting for: ${cond.toString().slice(0, 150)}\n  last message the admin saw: ${globalThis.__asock ? JSON.stringify(lastText(globalThis.__asock).slice(0, 500)) : '-'}`); };
let passed = 0; const ok = (n) => { passed++; console.log('  ✓', n); };

function fakeSock(userId) {
  const em = new EventEmitter();
  const sock = { ev: { on: (e, f) => em.on(e, f), off: (e, f) => em.off(e, f), emit: (e, p) => em.emit(e, p), removeAllListeners: () => em.removeAllListeners() }, user: { id: userId }, sent: [], calls: [],
    end() { sock.calls.push('end'); }, async logout() { sock.calls.push('logout'); }, async sendMessage(jid, content, opts) { const key = { id: `OUT${sock.sent.length + 1}`, remoteJid: jid, fromMe: true }; sock.sent.push({ jid, content, opts, key }); return { key, message: content }; } };
  return sock;
}
let seq = 0;
const msg = ({ chat, text, fromMe = false }) => ({ key: { id: `M${++seq}`, remoteJid: chat, fromMe }, message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000), pushName: 'Admin' });
const up = (sock, messages) => sock.ev.emit('messages.upsert', { messages, type: 'notify' });
const online = (tenant, sock) => { const c = new TenantContext(tenant); c.attach(sock); c.markOnline(); return c; };
const lastText = (s) => s.sent.at(-1)?.content?.text ?? '';
const recent = (s, re, n = 4) => s.sent.slice(-n).some((m) => re.test(m.content?.text ?? ''));
const rec = (id, number) => ({ id, number, status: 'active', plan: 't', expiresAt: null, createdAt: 0, sudo: [] });
const rowsOf = async (id) => { const a = await getAdapter(); let n = 0; for (const ns of TENANT_NAMESPACES) n += Object.keys(await a.getAll(tenantStore(id, ns).physicalTable)).length; return n; };
const fill = async (id) => { for (const ns of TENANT_NAMESPACES) { const s = tenantStore(id, ns); await s.set('k1', { v: 1 }); await s.set('k2', { v: 2 }); } };
let n = 0;
const mk = async (label) => { const id = `del${++n}`; await createTenant({ id, number: `234730${String(n).padStart(7, '0')}`, label }); await patchTenant(id, { status: 'active', plan: 'monthly' }); return id; };

// ═══ A. the table list cannot go stale ═══════════════════════════════════════
{
  const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : f.endsWith('.ts') ? [join(d, f)] : []));
  const used = new Set(), odd = [];
  for (const file of walk('./src').filter((f) => !f.endsWith('core/purge.ts'))) {       // purge.ts is the list being checked
    const text = readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\.store\(\s*([^)]*)\)/g)) { const lit = /^['"]([a-z_]+)['"]$/.exec(m[1].trim()); if (lit) used.add(lit[1]); else odd.push(`${file}: .store(${m[1]})`); }
    for (const m of text.matchAll(/tenantStore\(\s*[^,)]+,\s*([^)]*)\)/g)) { const lit = /^['"]([a-z_]+)['"]$/.exec(m[1].trim()); if (lit) used.add(lit[1]); else if (!file.endsWith('tenantStore.ts') && !file.endsWith('tenantContext.ts')) odd.push(`${file}: tenantStore(…, ${m[1]})`); }
  }
  assert.deepEqual(odd, [], 'every per-tenant table is opened by a literal name, so the list below can be checked against the source');
  const missing = [...used].filter((u) => !TENANT_NAMESPACES.includes(u));
  assert.deepEqual(missing, [], `these tables hold customer data but are not in TENANT_NAMESPACES (core/purge.ts), so deleting a customer would leave them behind: ${missing.join(', ')}`);
  assert.ok(used.has('auth') && used.has('orders') && used.has('settings'), 'the scan really found the stores');
  ok(`the delete list covers all ${used.size} per-tenant tables the code uses (a new table that is not added there fails this test)`);
}

// ═══ B. the purge ════════════════════════════════════════════════════════════
{
  const a = await mk('A'), shopLike = await mk('B'), other = await mk('C');
  await fill(a); await fill(shopLike); await fill(other);
  await tenantStore(a, 'orders').set('k3', { v: 3 });
  const before = await rowsOf(other);
  const r = await purgeTenantData(a);
  assert.deepEqual([r.tables, r.rows], [TENANT_NAMESPACES.length, TENANT_NAMESPACES.length * 2 + 1]);
  assert.equal(await rowsOf(a), 0, 'every table of the customer is empty'); assert.equal(await rowsOf(other), before, 'another customer is untouched'); assert.equal(await rowsOf(shopLike), before);
  assert.equal((await purgeTenantData(a)).rows, 0, 'running it again is harmless');
  // a customer whose id starts with another's id is never matched: "t_ab_" cannot be a prefix of "t_abc_"
  const ab = await mk('ab'), abc = await mk('abc'); await patchTenant(ab, {}); const idAb = `ab${n}`, idAbc = `abc${n}`;
  await createTenant({ id: idAb, number: '2347399999991' }); await createTenant({ id: idAbc, number: '2347399999992' }); await fill(idAb); await fill(idAbc);
  await purgeTenantData(idAb); assert.equal(await rowsOf(idAb), 0); assert.equal(await rowsOf(idAbc), TENANT_NAMESPACES.length * 2, 'a customer whose id begins with the same letters keeps everything');
  // a database error is raised, never swallowed: the customer record must stay so the delete can be retried
  const adapter = await getAdapter(); const realDel = adapter.del; await fill(a); let failures = 0;
  adapter.del = async (...args) => { if (failures++ < 1) throw new Error('database unavailable'); return realDel.apply(adapter, args); };
  await assert.rejects(purgeTenantData(a), /database unavailable/); adapter.del = realDel;
  assert.ok((await rowsOf(a)) > 0, 'the failed run left data behind…'); await purgeTenantData(a); assert.equal(await rowsOf(a), 0, '…and running it again finishes the job');
  ok('purge: every table emptied and read back, other customers (even with a similar id) untouched, repeatable, and a database error is raised instead of hidden');
}

// ═══ C. signing the device out ═══════════════════════════════════════════════
{
  const sm = new SessionManager(); const released = []; sm.on('released', (c) => released.push(c.id));
  const add = (id, sock, onlineNow = true) => { const ctx = new TenantContext(rec(id, `23474${id.length}0000000`)); if (onlineNow) { ctx.attach(sock); ctx.markOnline(); } const rt = { ctx, retries: 0, connecting: false, stopping: false, pairRequested: false, pairAttempts: 0 }; sm.runtimes.set(id, rt); return rt; };
  const s1 = fakeSock('1:1@s.whatsapp.net'); const rt1 = add('r1', s1); let stoppingWhenLogout = null; s1.logout = async () => { stoppingWhenLogout = rt1.stopping; s1.calls.push('logout'); };
  assert.deepEqual(await sm.removeTenant('r1'), { wasRunning: true, loggedOut: true });
  assert.equal(stoppingWhenLogout, true, 'the close that follows a logout is never treated as a fault to reconnect from'); assert.ok(s1.calls.indexOf('logout') < s1.calls.indexOf('end'), 'signed out first, then the connection is closed'); assert.deepEqual(released, ['r1']); assert.equal(sm.runtimes.has('r1'), false);
  const s2 = fakeSock('2:1@s.whatsapp.net'); add('r22', s2); s2.logout = async () => { throw new Error('connection closed'); };
  assert.deepEqual(await sm.removeTenant('r22'), { wasRunning: true, loggedOut: false }, 'a failing logout is reported, and the session is still removed'); assert.ok(released.includes('r22'));
  const s3 = fakeSock('3:1@s.whatsapp.net'); add('r333', s3); s3.logout = () => new Promise(() => {});
  const t0 = Date.now(); assert.deepEqual(await sm.removeTenant('r333', 60), { wasRunning: true, loggedOut: false }); assert.ok(Date.now() - t0 < 1500, 'a logout that hangs cannot hold the delete up'); assert.ok(released.includes('r333'));
  const s4 = fakeSock('4:1@s.whatsapp.net'); add('r4444', s4, false); assert.deepEqual(await sm.removeTenant('r4444'), { wasRunning: true, loggedOut: false }); assert.ok(!s4.calls.includes('logout'), 'an offline session has nothing to log out');
  assert.deepEqual(await sm.removeTenant('nobody'), { wasRunning: false, loggedOut: false });
  ok('the device is signed out of WhatsApp before the session is removed; a failing or hanging logout never blocks the delete; offline and unknown sessions are handled');
}

// ═══ D. deleting a customer ══════════════════════════════════════════════════
{
  const id = await mk('Gone Shop'), keep = await mk('Stays'); await fill(id); await fill(keep);
  const removed = []; const sessions = { removeTenant: async (x) => { removed.push([x, (await getTenant(x)).status]); return { wasRunning: true, loggedOut: true }; }, list: () => [], start: async () => ({}) };
  await billing.recordPayment(sessions, await getTenant(id), { amount: 15000, days: 30, note: 'ref 1' }); await billing.recordPayment(sessions, await getTenant(id), { amount: 5000, days: 10 });
  const res = await deleteCustomer(sessions, id, { settleMs: 0, sleep: async () => {} });
  assert.deepEqual([res.id, res.wasRunning, res.loggedOut, res.keptPayments], [id, true, true, 2]); assert.ok(res.rows >= TENANT_NAMESPACES.length * 2);
  assert.deepEqual(removed, [[id, 'paused']], 'they were paused before anything was torn down');
  assert.equal(await getTenant(id), null); assert.equal(await rowsOf(id), 0); assert.equal((await listTenants()).some((t) => t.id === id), false);
  assert.equal(await rowsOf(keep), TENANT_NAMESPACES.length * 2, 'other customers keep everything'); assert.ok(await getTenant(keep));
  assert.equal((await billing.listPayments(id)).length, 2, 'payment records are the admin’s accounts and stay');
  await assert.rejects(deleteCustomer(sessions, 'nosuchid', { settleMs: 0 }), /there is no customer/);
  await createTenant({ id: 'ctlq', number: config.adminNumber });
  await assert.rejects(deleteCustomer(sessions, 'ctlq', { settleMs: 0 }), /control account/); assert.ok(await getTenant('ctlq'), 'the control account is never touched');
  // a straggler: something writes after the session stopped but before the second pass; it is caught
  const late = await mk('Late'); await fill(late); const lateStore = tenantStore(late, 'queue');
  await deleteCustomer({ removeTenant: async () => ({ wasRunning: true, loggedOut: false }) }, late, { settleMs: 1, sleep: async () => { await lateStore.set('straggler', { v: 9 }); } });
  assert.equal(await rowsOf(late), 0, 'work that was already in flight cannot leave anything behind'); assert.equal(await getTenant(late), null);
  // an interrupted delete keeps the record, so it can simply be run again
  const half = await mk('Half'); await fill(half); const adapter = await getAdapter(); const realDel = adapter.del; adapter.del = async () => { throw new Error('db down'); };
  await assert.rejects(deleteCustomer(sessions, half, { settleMs: 0, sleep: async () => {} }), /db down/); adapter.del = realDel;
  assert.equal((await getTenant(half)).status, 'paused', 'still there, still paused'); await deleteCustomer(sessions, half, { settleMs: 0, sleep: async () => {} }); assert.equal(await getTenant(half), null); assert.equal(await rowsOf(half), 0);
  ok('delete: paused first, session removed, every table emptied twice, record removed last; payments kept; the control account and unknown ids refused; in-flight work caught; an interrupted delete can be re-run');
}

// ═══ E. the admin's commands and screens ═════════════════════════════════════
{
  const CTL = config.adminNumber; const asock = fakeSock(`${CTL}:5@s.whatsapp.net`); globalThis.__asock = asock;
  await createTenant({ id: 'ctlz', number: CTL }); await patchTenant('ctlz', { status: 'active', plan: 'admin' });
  const actl = online(rec('ctlz', CTL), asock);
  const removed = []; const sessions = { start: async () => ({}), stop: async () => {}, halt: async () => {}, get: (i) => (i === 'ctlz' ? actl : undefined), list: () => [actl], removeTenant: async (x) => { removed.push(x); return { wasRunning: true, loggedOut: true }; } };
  const ah = new PluginHost({ sessions }); [corePlugin, adminPlugin].forEach((p) => ah.register(p)); ah.onSocket(actl, asock); bs.registerPromptListener(asock);
  const chat = `${CTL}@s.whatsapp.net`; const say = (t) => up(asock, [msg({ chat, fromMe: true, text: t })]);
  const a = await mk('Doomed Shop'), b = await mk('Menu Doomed'), c = await mk('Safe Shop'); await fill(a); await fill(b); await fill(c);
  await sleep(600); say('.admin delete nosuchid'); await must(() => /There is no customer "nosuchid"/.test(lastText(asock)));
  await sleep(600); say('.admin delete ctlz'); await must(() => /cannot be deleted/.test(lastText(asock))); assert.ok(await getTenant('ctlz'));
  await sleep(600); say(`.admin delete ${a}`); await must(() => /permanently deletes \*Doomed Shop\*/.test(lastText(asock)) && new RegExp(`\\.admin delete ${a} DELETE`).test(lastText(asock)));
  assert.ok(await getTenant(a), 'the first message only explains: nothing is deleted'); assert.equal(removed.length, 0);
  await sleep(600); say(`.admin delete ${a} delete`); await must(() => /permanently deletes/.test(lastText(asock))); assert.ok(await getTenant(a), 'the confirmation word is exact: lowercase does not count');
  await sleep(600); say(`.admin delete ${a} DELETE`); await must(() => /Deleted \*del\d+\* and everything stored about them/.test(lastText(asock)));
  assert.match(lastText(asock), /signed out of WhatsApp/); assert.match(lastText(asock), /Old database backups still contain their data/); assert.deepEqual(removed, [a]);
  assert.equal(await getTenant(a), null); assert.equal(await rowsOf(a), 0); assert.equal(await rowsOf(c), TENANT_NAMESPACES.length * 2);
  // the menu: customer → 🗑 → type the id
  await sleep(600); say('.admin'); await must(() => /Admin/.test(lastText(asock)) && /Customers/.test(lastText(asock)));
  say('1'); await must(() => /Menu Doomed/.test(lastText(asock)));
  say(new RegExp(`(\\d)️⃣\\s+\\*Menu Doomed`).exec(lastText(asock))?.[1]); await must(() => /Number: 2347/.test(lastText(asock)));
  const delNo = /(\d)️⃣\s+\*🗑 Delete customer and data\*/.exec(lastText(asock))?.[1]; assert.ok(delNo, 'the customer screen offers Delete (and it is the last option)');
  say(delNo); await must(() => new RegExp(`type their id exactly: \\*${b}\\*`).test(lastText(asock)));
  say('yes please'); await must(() => recent(asock, new RegExp(`Type exactly ${b} to delete`))); assert.ok(await getTenant(b), 'a wrong answer deletes nothing');
  say('cancel'); await must(() => /Nothing was deleted/.test(lastText(asock))); assert.ok(await getTenant(b));
  await sleep(600); say('.admin'); await must(() => /Customers/.test(lastText(asock))); say('1'); await must(() => /Menu Doomed/.test(lastText(asock)));
  say(new RegExp(`(\\d)️⃣\\s+\\*Menu Doomed`).exec(lastText(asock))?.[1]); await must(() => /Number: 2347/.test(lastText(asock)));
  say(/(\d)️⃣\s+\*🗑 Delete customer and data\*/.exec(lastText(asock))?.[1]); await must(() => /type their id exactly/.test(lastText(asock))); say(b);
  await must(() => new RegExp(`Deleted \\*${b}\\* and everything stored about them`).test(lastText(asock)));
  assert.equal(await getTenant(b), null); assert.equal(await rowsOf(b), 0); assert.deepEqual(removed, [a, b]); assert.ok(await getTenant(c));
  ok('admin: .admin delete explains first and needs the exact word DELETE; the menu asks for the customer’s exact id, ignores wrong answers, can be cancelled; the control account and unknown ids are refused');
}

console.log(`\n${passed} delete-customer checks passed`); process.exit(0);
