import { config } from '../config.js';
import { logLine } from './log.js';
import { count } from './metrics.js';
import { buildIncoming } from './message.js';
/** Never let one stuck handler freeze a tenant's whole message queue. */
function withTimeout(work, ms, label) {
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            count('handler_errors');
            logLine('warn', 'router', `${label} still running after ${ms}ms, moving on`, { ms });
            resolve();
        }, ms);
        work.then(() => { clearTimeout(timer); resolve(); }, (err) => { count('handler_errors'); logLine('error', 'router', `${label} failed: ${err?.message ?? err}`, { error: err?.message ?? String(err) }); resolve(); });
    });
}
async function handle(host, ctx, sock, raw, appended) {
    const key = raw?.key;
    if (!key?.id || !key.remoteJid)
        return;
    // "append" = delivered while we were offline, or an echo of our own send. Keep only recent
    // messages from other people, so vendor posts missed during a restart are still ingested.
    if (appended && key.fromMe)
        return;
    // Per tenant, so two resellers in the same vendor group both process the same post.
    if (!ctx.firstSight(`${key.remoteJid}|${key.id}`))
        return;
    const m = await buildIncoming(ctx, sock, host.services, raw, appended);
    if (!m)
        return;
    if (appended && Date.now() - m.timestamp > config.catchUpWindowMs)
        return;
    count('messages_received');
    await host.dispatch(m);
    count('messages_handled');
}
/**
 * Attach the router to one socket. Messages are handled strictly in arrival order, one at a
 * time per tenant, which keeps vendor albums (several images, then a caption) in sequence.
 * Different tenants never wait on each other. The listener dies with the socket.
 */
export function attachRouter(host, ctx, sock) {
    let chain = Promise.resolve();
    sock.ev.on('messages.upsert', ({ messages, type }) => {
        if (type !== 'notify' && type !== 'append')
            return;
        for (const raw of messages ?? []) { // every message in the batch, not just the first
            chain = chain.then(() => withTimeout(handle(host, ctx, sock, raw, type === 'append'), config.handlerTimeoutMs, `${ctx.id}/${raw?.key?.id}`));
        }
    });
}
