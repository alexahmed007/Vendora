import { config } from '../config.js';
import { definePlugin } from '../core/plugin.js';
import { counter, problemCounts, recentProblems } from '../core/metrics.js';
import { rssMb } from '../core/memoryGuard.js';
import { getAdapter } from '../store/pluginStore.js';
import { noticeAudience, startNotice } from '../core/adminBroadcast.js';
import { deleteCustomer } from '../core/deleteCustomer.js';
import { formatPlatformStats, gatherPlatformStats } from '../core/platformStats.js';
import { billingOverview, extendPlan, fmtDate, listPayments, money, recordPayment, timeLeft } from '../core/billing.js';
import { createTenant, getTenant, listTenants, patchTenant, planEnded } from '../store/tenants.js';
import { appCtxFrom, askNumber, askValue, back, exit, go, replace, runApp, stay } from '../ui/appUi.js';
const DAY = 86_400_000;
const PAGE = 6;
const HELP = [
    '*Admin*',
    '.admin            open the admin menu',
    '.admin add <id> <number> [label] [days]',
    '.admin list | status',
    '.admin pause|resume|restart <id>',
    '.admin extend <id> <days>',
    '.admin pay <id> <amount> [days=30] [note]   record a payment and extend',
    '.admin billing                                who is ending soon, who has lapsed',
    '.admin delete <id>                            delete a customer AND their data (asks you to confirm)',
    '.admin stats                                  how busy each customer is (counts only)',
    '.admin problems                               errors and warnings since start, newest first',
].join('\n');
const asDays = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 && n <= 3650 ? n : null;
};
const dateOf = (t) => (t.expiresAt ? new Date(t.expiresAt).toISOString().slice(0, 10) : 'no expiry');
const isControl = (t) => config.adminNumber !== '' && t.number === config.adminNumber;
/** Shared by the menu and the text commands, so both behave identically. */
async function addCustomer(sessions, id, number, label, days) {
    const tenant = await createTenant({ id: id.toLowerCase(), number, label, expiresAt: days ? Date.now() + days * DAY : null });
    await sessions.start(tenant);
    return tenant;
}
const fmtWhen = (ts) => new Intl.DateTimeFormat('en-GB', { timeZone: config.timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ts));
const extendCustomer = extendPlan;
const deletedNote = (r) => [
    `🗑 Deleted *${r.id}* and everything stored about them (${r.rows} record${r.rows === 1 ? '' : 's'}).`,
    r.wasRunning
        ? (r.loggedOut ? 'Their linked device was signed out of WhatsApp.' : '⚠️ I could not sign their device out. Ask them to remove it under WhatsApp → Linked devices.')
        : 'Their session was not running, so the linked device is still on their phone: ask them to remove it under WhatsApp → Linked devices.',
    r.keptPayments ? `Kept ${r.keptPayments} payment record${r.keptPayments === 1 ? '' : 's'} (your accounts: amounts and dates only).` : '',
    'Old database backups still contain their data until you delete those too.',
].filter(Boolean).join('\n');
const extendNote = (r, days) => `📅 Extended by ${days} days: runs until ${fmtWhen(r.expiresAt)}.` +
    (r.wasExpired ? (r.started ? ' ▶️ Their session is starting now; if they need to re-link, the pairing code will arrive here.' : ' ⚠️ I couldn’t start their session (at capacity or memory guard closed). Try Start / resume from their page.') : '');
/** Start or restart a customer. An expired plan is NOT revived by this: extend it first. */
async function startTenantAgain(sessions, t, restart) {
    const fresh = (await getTenant(t.id).catch(() => null)) ?? t; // a plan extended a moment ago lives in the store, not in this screen's copy
    if (planEnded(fresh))
        return 'expired';
    if (restart)
        await sessions.stop(t.id);
    await patchTenant(t.id, { status: 'active' });
    return (await sessions.start({ ...fresh, status: 'active' })) ? 'started' : 'full';
}
const startNote = (r, t) => r === 'started' ? '▶️ Started. If they need to re-link, the pairing code will arrive here.'
    : r === 'expired' ? `⏹️ ${t.label || t.id}’s plan ended on ${dateOf(t)}. Choose *Extend 7 days* or *Extend 30 days* first; that starts them again.`
        : '⚠️ Couldn’t start (at capacity or memory guard closed). Check System.';
/** The Problems screen and `.admin problems`: counts since start and the latest warnings/errors (no log reading needed). */
function problemsText(now = Date.now()) {
    const pc = problemCounts();
    const mem = process.memoryUsage();
    const n = (x, one, many = `${one}s`) => `${x} ${x === 1 ? one : many}`;
    const lines = [
        `Since start: ${n(counter('messages_received'), 'message')} · ${n(counter('commands'), 'command')} · ${n(counter('posts_sent'), 'post')} sent (${counter('posts_failed')} failed) · ${n(counter('ai_replies'), 'AI reply', 'AI replies')} (${counter('ai_failures')} failed)`,
        `Problems: ${n(pc.error, 'error')} · ${n(pc.warn, 'warning')}`,
        `Memory: ${rssMb()}MB (heap ${Math.round(mem.heapUsed / 1048576)}MB · external ${Math.round(mem.external / 1048576)}MB)`,
    ];
    const recent = recentProblems(8);
    if (!recent.length)
        lines.push('', 'No warnings or errors since start ✅');
    else {
        const when = new Intl.DateTimeFormat('en-GB', { timeZone: config.timeZone, hour: '2-digit', minute: '2-digit', hour12: false });
        lines.push('', 'Latest (newest first):');
        for (const p of recent) {
            const text = p.msg.length > 80 ? `${p.msg.slice(0, 79)}…` : p.msg;
            lines.push(`• ${p.level === 'error' ? '❌' : '⚠️'} ${when.format(new Date(p.at))}${p.tenant ? ` · ${p.tenant}` : ''} · ${text}`);
        }
    }
    lines.push('', 'Full counters: /metrics (JSON) · /metrics?format=prom');
    return lines.join('\n');
}
// ── the admin menu (numbered, answered in your own chat) ─────────────────────
function adminScreens(sessions) {
    return {
        home: {
            async view() {
                const all = await listTenants();
                const by = (s) => all.filter((t) => t.status === s).length;
                return {
                    title: 'Admin',
                    subtitle: 'Platform control',
                    text: [
                        `Customers: ${all.length} (${by('active')} active · ${by('pending')} pending · ${by('needs_relink')} need re-link · ${by('paused')} paused · ${by('expired')} expired)`,
                        `Sessions running: ${sessions.list().length}/${config.maxSessions} · Memory ${rssMb()}MB`,
                    ].join('\n'),
                    options: [
                        { label: '👥 Customers', value: 'customers', description: 'Open, pause, extend, restart' },
                        { label: '➕ Add customer', value: 'add', description: 'Creates them and sends you a pairing code' },
                        { label: '📊 System', value: 'system' },
                        { label: '💰 Billing', value: 'billing', description: 'Ending soon, lapsed, payments' },
                        { label: '📈 Activity', value: 'activity', description: 'Posts, replies and orders per customer' },
                        { label: '📣 Message customers', value: 'notice', description: 'One notice to every live customer' },
                        { label: '🔄 Refresh', value: 'refresh' },
                        { label: '🩺 Problems', value: 'problems', description: 'Errors, warnings and counts since start' },
                    ],
                };
            },
            async select(value, app) {
                if (value === 'customers')
                    return go('customers', { page: 0 });
                if (value === 'system')
                    return go('system');
                if (value === 'problems')
                    return go('problems');
                if (value === 'billing')
                    return go('billing');
                if (value === 'activity')
                    return go('activity');
                if (value === 'notice') {
                    const audience = noticeAudience(await listTenants());
                    if (!audience.length)
                        return stay('There are no live customers to message yet.');
                    const text = await askValue(app, {
                        prompt: `Write the notice for ${audience.length} customer${audience.length === 1 ? '' : 's'} (${audience.map((t) => t.label || t.id).join(', ')}). Up to 600 characters.`,
                        parse: (t) => (t.length >= 3 && t.length <= 600 ? t : null),
                        hint: 'Send between 3 and 600 characters, or *cancel* to stop.',
                    });
                    if (text === null)
                        return stay('Cancelled.');
                    const yes = await askValue(app, { prompt: `This goes to every customer above:\n\n“${text}”\n\nReply *yes* to send, or *cancel* to stop.`, parse: (t) => (t.trim().toLowerCase() === 'yes' ? true : null), hint: 'Reply yes to send, or *cancel* to stop.' });
                    if (yes === null)
                        return stay('Cancelled. Nothing was sent.');
                    const r = await startNotice(sessions, text);
                    if (r.state === 'busy')
                        return stay('⏳ A notice is still being sent. Wait for its summary, then send the next one.');
                    if (r.state === 'none')
                        return stay('There are no live customers to message yet.');
                    return stay(`📣 Sending to ${r.count} customer${r.count === 1 ? '' : 's'} in the background, spaced out like any bulk sending (about ${Math.max(1, Math.round((r.count * 30) / 60))} min). A summary arrives here when it is done.`);
                }
                if (value !== 'add')
                    return stay();
                const id = await askValue(app, {
                    prompt: 'Customer id: 2-24 lowercase letters or digits (e.g. acme)',
                    parse: (t) => (/^[a-z0-9]{2,24}$/.test(t.toLowerCase()) ? t.toLowerCase() : null),
                    hint: 'Use 2-24 lowercase letters or digits, no spaces.',
                });
                if (id === null)
                    return stay('Cancelled.');
                if (await getTenant(id))
                    return stay(`⚠️ "${id}" already exists.`);
                const number = await askValue(app, {
                    prompt: 'Their WhatsApp number with country code, digits only (e.g. 2348012345678)',
                    parse: (t) => {
                        const d = t.replace(/\D/g, '');
                        return d.length >= 8 && d.length <= 15 ? d : null;
                    },
                    hint: 'Send 8-15 digits, country code first.',
                });
                if (number === null)
                    return stay('Cancelled.');
                const label = await askValue(app, {
                    prompt: 'Business name (or send - to skip)',
                    parse: (t) => (t.length <= 60 ? (t === '-' ? '' : t) : null),
                    hint: 'Keep it under 60 characters.',
                });
                if (label === null)
                    return stay('Cancelled.');
                const days = await askNumber(app, 'Trial days (0 = no expiry)', 0, 3650);
                if (days === null)
                    return stay('Cancelled.');
                const t = await addCustomer(sessions, id, number, label || undefined, days || null);
                return stay(`✅ Added *${t.id}*. A pairing code will arrive in this chat in a few seconds. Send it to them: WhatsApp → Linked devices → Link with phone number.`);
            },
        },
        customers: {
            async view(_app, params) {
                const all = (await listTenants()).sort((a, b) => a.id.localeCompare(b.id));
                const pages = Math.max(1, Math.ceil(all.length / PAGE));
                const page = Math.min(Math.max(0, params.page), pages - 1);
                const slice = all.slice(page * PAGE, page * PAGE + PAGE);
                const options = slice.map((t) => ({
                    label: `${t.label || t.id} · ${t.status}`,
                    value: `t:${t.id}`,
                    description: `${sessions.get(t.id)?.state ?? 'not running'} · ${dateOf(t)}`,
                }));
                if (page > 0)
                    options.push({ label: '⬅️ Previous page', value: `page:${page - 1}`, description: '' });
                if (page < pages - 1)
                    options.push({ label: '➡️ Next page', value: `page:${page + 1}`, description: '' });
                return {
                    title: 'Customers',
                    text: all.length ? `Page ${page + 1} of ${pages} · ${all.length} total` : 'No customers yet. Go back and choose ➕ Add customer.',
                    options,
                };
            },
            select(value) {
                if (value.startsWith('page:'))
                    return replace('customers', { page: Number(value.slice(5)) });
                if (value.startsWith('t:'))
                    return go('customer', { id: value.slice(2) });
                return stay();
            },
        },
        customer: {
            async view(_app, params) {
                const t = await getTenant(params.id);
                if (!t)
                    return { title: 'Customer', text: 'This customer no longer exists.', options: [] };
                const last = (await listPayments(t.id))[0];
                const live = sessions.get(t.id);
                const running = Boolean(live);
                const options = [];
                if (!isControl(t)) {
                    options.push(running || t.status === 'active' ? { label: '⏸️ Pause', value: 'pause' } : { label: '▶️ Start / resume', value: 'resume' });
                }
                if (running)
                    options.push({ label: '🔁 Restart session', value: 'restart' });
                options.push({ label: '📅 Extend 7 days', value: 'ext7' }, { label: '📅 Extend 30 days', value: 'ext30' });
                if (!isControl(t))
                    options.push({ label: '💳 Record payment', value: 'pay', description: 'Money received: adds the days' }, { label: '🗑 Delete customer and data', value: 'delete', description: 'Permanent' });
                return {
                    title: t.label || t.id,
                    subtitle: `id ${t.id}`,
                    text: [
                        `Number: ${t.number}`,
                        `Status: ${t.status} · session ${live?.state ?? 'not running'}`,
                        `Plan: ${t.plan} · until ${dateOf(t)}${t.expiresAt ? ` (${timeLeft(t)})` : ''}`,
                        last ? `Last payment: ${money(last.amount)} on ${fmtDate(last.at)} (+${last.days} days${last.note ? `, ${last.note}` : ''})` : '',
                        t.status === 'needs_relink' ? '⚠️ They unlinked the device. Choose Start / resume to get a fresh pairing code.' : '',
                    ].filter(Boolean).join('\n'),
                    options,
                };
            },
            async select(value, app, params) {
                const t = await getTenant(params.id);
                if (!t)
                    return back();
                switch (value) {
                    case 'pause':
                        if (isControl(t))
                            return stay('You can’t pause the control tenant: it runs this chat.');
                        await sessions.halt(t.id, 'paused');
                        return stay('⏸️ Paused.');
                    case 'resume':
                    case 'restart': {
                        return stay(startNote(await startTenantAgain(sessions, t, value === 'restart'), t));
                    }
                    case 'ext7':
                    case 'ext30': {
                        const n = value === 'ext7' ? 7 : 30;
                        return stay(extendNote(await extendCustomer(sessions, t, n), n));
                    }
                    case 'pay': {
                        if (isControl(t))
                            return stay();
                        const amount = await askNumber(app, `Amount received from ${t.label || t.id} (${config.platformCurrency}, a number)`, 1, 1_000_000_000);
                        if (amount === null)
                            return stay('Cancelled.');
                        const days = await askNumber(app, 'Days it buys (30 = one month)', 1, 3650);
                        if (days === null)
                            return stay('Cancelled.');
                        const note = await askValue(app, { prompt: 'A note, e.g. transfer reference (or send - to skip)', parse: (x) => (x.length <= 120 ? (x === '-' ? '' : x) : null), hint: 'Keep it under 120 characters.' });
                        if (note === null)
                            return stay('Cancelled.');
                        const r = await recordPayment(sessions, t, { amount, days, note });
                        return stay(`✅ Recorded ${money(r.payment.amount)} from ${t.label || t.id}. ${extendNote(r, days)}`);
                    }
                    case 'delete': {
                        if (isControl(t))
                            return stay();
                        const sure = await askValue(app, {
                            prompt: `⚠️ This permanently deletes *${t.label || t.id}* and everything stored about them: their WhatsApp login, items, orders, leads, settings and customers' numbers. It cannot be undone. Their payment records stay in your accounts.\n\nTo confirm, type their id exactly: *${t.id}*`,
                            parse: (x) => (x.trim() === t.id ? true : null),
                            hint: `Type exactly ${t.id} to delete, or *cancel* to stop.`,
                        });
                        if (sure === null)
                            return stay('Cancelled. Nothing was deleted.');
                        try {
                            const r = await deleteCustomer(sessions, t.id);
                            return exit(deletedNote(r)); // the customer's screen no longer exists: end the menu with the summary
                        }
                        catch (err) {
                            return stay(`❌ Could not finish deleting ${t.id}: ${err.message}. Nothing is lost by trying again.`);
                        }
                    }
                    default:
                        return stay();
                }
            },
        },
        billing: {
            async view() {
                const o = await billingOverview();
                const line = (t) => `• ${t.label || t.id}: ${timeLeft(t)} (${dateOf(t)})`;
                const options = [...o.endingSoon.slice(0, 5), ...o.lapsed.slice(0, 5)].map((t) => ({ label: `${t.label || t.id} · ${timeLeft(t)}`, value: `t:${t.id}`, description: '' }));
                options.push({ label: '🔄 Refresh', value: 'refresh', description: '' });
                return {
                    title: 'Billing',
                    text: [
                        `Customers: ${o.customers} (${o.noExpiry} with no end date)`,
                        `Received in the last 30 days: ${money(o.paid30)} (${o.payments30} payment${o.payments30 === 1 ? '' : 's'})`,
                        o.endingSoon.length ? `Ending within 7 days:\n${o.endingSoon.slice(0, 5).map(line).join('\n')}` : 'Nobody is ending within 7 days.',
                        o.lapsed.length ? `Lapsed:\n${o.lapsed.slice(0, 5).map(line).join('\n')}` : 'Nobody has lapsed.',
                        'Pick a customer to record a payment or extend.',
                    ].join('\n\n'),
                    options,
                };
            },
            select(value) {
                if (value.startsWith('t:'))
                    return go('customer', { id: value.slice(2) });
                return stay();
            },
        },
        activity: {
            async view() {
                const s = await gatherPlatformStats(sessions);
                return { title: 'Activity', text: s.customers ? formatPlatformStats(s) : 'No live customers yet.', options: [{ label: '🔄 Refresh', value: 'refresh', description: '' }] };
            },
            select: () => stay(),
        },
        system: {
            async view() {
                const adapter = await getAdapter();
                return {
                    title: 'System',
                    text: [
                        `Memory: ${rssMb()}MB (soft ${config.memSoftMb} · hard ${config.memHardMb})`,
                        `Storage: ${adapter.name}`,
                        `Sessions (${sessions.list().length}/${config.maxSessions}):`,
                        ...sessions.list().map((c) => `• ${c.id}: ${c.state}`),
                    ].join('\n'),
                    options: [{ label: '🔄 Refresh', value: 'refresh' }],
                };
            },
            select: () => stay(),
        },
        problems: {
            async view() {
                return { title: 'Problems', text: problemsText(), options: [{ label: '🔄 Refresh', value: 'refresh' }] };
            },
            select: () => stay(),
        },
    };
}
export default definePlugin({
    name: 'admin',
    priority: 5,
    commands: [
        {
            name: 'admin',
            access: 'admin', // only the owner of the control tenant; anyone else is ignored silently
            description: 'Admin menu: customers and system (platform owner)',
            cooldownMs: 500,
            interactive: true,
            run: async (c) => {
                const { sessions } = c.services;
                const [sub = '', ...a] = c.args;
                // No subcommand: the numbered admin menu, always in your own chat.
                if (sub === '' || sub.toLowerCase() === 'menu') {
                    const app = appCtxFrom(c);
                    if (!c.isOwnChat) {
                        app.chatId = c.ownChatId;
                        app.message = undefined;
                    }
                    await runApp(app, adminScreens(sessions), 'home');
                    return;
                }
                switch (sub.toLowerCase()) {
                    case 'add': {
                        const [id, number, label, days] = a;
                        if (!id || !number)
                            return void (await c.replyPrivate(HELP));
                        const trial = days === undefined ? null : asDays(days);
                        if (days !== undefined && trial === null)
                            return void (await c.replyPrivate('Days must be a number from 1 to 3650.'));
                        const tenant = await addCustomer(sessions, id, number, label, trial);
                        await c.replyPrivate(`✅ Added *${tenant.id}* (${tenant.number}). A pairing code will arrive in this chat shortly. Send it to the customer: WhatsApp → Linked devices → Link with phone number.`);
                        return;
                    }
                    case 'list': {
                        const all = await listTenants();
                        if (!all.length)
                            return void (await c.replyPrivate('No customers yet.'));
                        await c.replyPrivate(all.map((t) => `• *${t.id}* · ${t.status} · ${sessions.get(t.id)?.state ?? 'not running'} · ${dateOf(t)}${t.label ? ` · ${t.label}` : ''}`).join('\n'));
                        return;
                    }
                    case 'status': {
                        const running = sessions.list();
                        const pc = problemCounts();
                        await c.replyPrivate(`Memory: ${rssMb()}MB (soft ${config.memSoftMb} / hard ${config.memHardMb})\nSessions: ${running.length}/${config.maxSessions}\n` +
                            running.map((x) => `• ${x.id}: ${x.state}`).join('\n') +
                            `\nProblems since start: ${pc.error} error${pc.error === 1 ? '' : 's'} · ${pc.warn} warning${pc.warn === 1 ? '' : 's'} (.admin problems)`);
                        return;
                    }
                    case 'problems': {
                        await c.replyPrivate(`🩺 *Problems*\n${problemsText()}`);
                        return;
                    }
                    case 'pause': {
                        const [id] = a;
                        const t = id ? await getTenant(id) : null;
                        if (!t)
                            return void (await c.replyPrivate('Unknown customer id.'));
                        if (isControl(t))
                            return void (await c.replyPrivate('You can’t pause the control tenant: it runs this chat.'));
                        await sessions.halt(t.id, 'paused');
                        await c.replyPrivate(`⏸️ ${t.id} paused.`);
                        return;
                    }
                    case 'resume':
                    case 'restart': {
                        const [id] = a;
                        const t = id ? await getTenant(id) : null;
                        if (!t)
                            return void (await c.replyPrivate('Unknown customer id.'));
                        const r = await startTenantAgain(sessions, t, sub.toLowerCase() === 'restart');
                        await c.replyPrivate(r === 'started' ? `▶️ ${t.id} started.` : r === 'expired' ? `⏹️ ${t.id}’s plan ended on ${dateOf(t)}. Extend it first: .admin extend ${t.id} 7` : `Could not start ${t.id} (at capacity or memory guard closed). Try .admin status.`);
                        return;
                    }
                    case 'pay': {
                        const [id, amountText, daysText, ...noteWords] = a;
                        const t = id ? await getTenant(id) : null;
                        const amount = Number((amountText ?? '').replace(/,/g, ''));
                        const days = daysText === undefined ? 30 : Number(daysText);
                        if (!t || isControl(t) || !(amount > 0) || !Number.isInteger(days) || days < 1 || days > 3650)
                            return void (await c.replyPrivate(HELP));
                        const r = await recordPayment(sessions, t, { amount, days, note: noteWords.join(' ') });
                        await c.replyPrivate(`${t.id}: ✅ Recorded ${money(r.payment.amount)}. ${extendNote(r, days)}`);
                        return;
                    }
                    case 'delete': {
                        const [id, word] = a;
                        const t = id ? await getTenant(id) : null;
                        if (!t)
                            return void (await c.replyPrivate(id ? `There is no customer "${id}".` : HELP));
                        if (isControl(t))
                            return void (await c.replyPrivate('That is your own control account: it cannot be deleted.'));
                        if (word !== 'DELETE') {
                            await c.replyPrivate([
                                `⚠️ This permanently deletes *${t.label || t.id}* (${t.id}) and everything stored about them: their WhatsApp login, items, orders, leads, settings and customers' numbers. Their payment records stay in your accounts. It cannot be undone.`,
                                `To go ahead send: .admin delete ${t.id} DELETE`,
                            ].join('\n\n'));
                            return;
                        }
                        try {
                            await c.replyPrivate(deletedNote(await deleteCustomer(sessions, t.id)));
                        }
                        catch (err) {
                            await c.replyPrivate(`❌ Could not finish deleting ${t.id}: ${err.message}. Nothing is lost by trying again.`);
                        }
                        return;
                    }
                    case 'stats': {
                        const s = await gatherPlatformStats(sessions);
                        await c.replyPrivate(s.customers ? `*Activity*\n${formatPlatformStats(s)}` : 'No live customers yet.');
                        return;
                    }
                    case 'billing': {
                        const o = await billingOverview();
                        const line = (t) => `• ${t.id}: ${timeLeft(t)} (${dateOf(t)})`;
                        await c.replyPrivate([
                            `*Billing* · ${o.customers} customers · ${money(o.paid30)} received in 30 days (${o.payments30})`,
                            o.endingSoon.length ? `Ending within 7 days:\n${o.endingSoon.map(line).join('\n')}` : 'Nobody is ending within 7 days.',
                            o.lapsed.length ? `Lapsed:\n${o.lapsed.map(line).join('\n')}` : 'Nobody has lapsed.',
                        ].join('\n\n'));
                        return;
                    }
                    case 'extend': {
                        const [id, days] = a;
                        const t = id ? await getTenant(id) : null;
                        const n = asDays(days);
                        if (!t || n === null)
                            return void (await c.replyPrivate(HELP));
                        await c.replyPrivate(`${t.id}: ${extendNote(await extendCustomer(sessions, t, n), n)}`);
                        return;
                    }
                    default:
                        await c.replyPrivate(HELP);
                }
            },
        },
    ],
});
