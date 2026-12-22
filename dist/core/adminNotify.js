import { config } from '../config.js';
/** The control tenant's session (the one whose number is ADMIN_NUMBER), when it is online. */
export function controlSession(sessions) {
    if (!config.adminNumber)
        return null;
    return sessions.list().find((c) => c.tenant.number === config.adminNumber && c.online) ?? null;
}
/**
 * Send a message to the platform admin's own chat through the control tenant (the session whose
 * number is ADMIN_NUMBER). Returns false when that session isn't online, so callers can fall back
 * to the console.
 */
export async function notifyAdmin(sessions, text) {
    const control = controlSession(sessions);
    if (!control)
        return false;
    try {
        await control.getSock().sendMessage(`${config.adminNumber}@s.whatsapp.net`, { text });
        return true;
    }
    catch (err) {
        control.log.error(`admin notice failed: ${err.message}`);
        return false;
    }
}
/** Message one of the admin's own customers (by number) from the control tenant. */
export async function messageCustomer(sessions, number, text) {
    const control = controlSession(sessions);
    if (!control)
        return 'offline';
    try {
        await control.getSock().sendMessage(`${number}@s.whatsapp.net`, { text });
        return 'sent';
    }
    catch (err) {
        control.log.error(`message to ${number} failed: ${err.message}`);
        return 'failed';
    }
}
