import { config } from '../config.js';
import type { SessionManager } from './sessionManager.js';
import type { TenantContext } from './tenantContext.js';

/** The control tenant's session (the one whose number is ADMIN_NUMBER), when it is online. */
export function controlSession(sessions: Pick<SessionManager, 'list'>): TenantContext | null {
  if (!config.adminNumber) return null;
  return sessions.list().find((c) => c.tenant.number === config.adminNumber && c.online) ?? null;
}

/**
 * Send a message to the platform admin's own chat through the control tenant (the session whose
 * number is ADMIN_NUMBER). Returns false when that session isn't online, so callers can fall back
 * to the console.
 */
export async function notifyAdmin(sessions: SessionManager, text: string): Promise<boolean> {
  const control = controlSession(sessions);
  if (!control) return false;
  try {
    await control.getSock().sendMessage(`${config.adminNumber}@s.whatsapp.net`, { text });
    return true;
  } catch (err) {
    control.log.error(`admin notice failed: ${(err as Error).message}`);
    return false;
  }
}

export type SendResult = 'sent' | 'offline' | 'failed';

/** Message one of the admin's own customers (by number) from the control tenant. */
export async function messageCustomer(sessions: Pick<SessionManager, 'list'>, number: string, text: string): Promise<SendResult> {
  const control = controlSession(sessions);
  if (!control) return 'offline';
  try {
    await control.getSock().sendMessage(`${number}@s.whatsapp.net`, { text });
    return 'sent';
  } catch (err) {
    control.log.error(`message to ${number} failed: ${(err as Error).message}`);
    return 'failed';
  }
}
