import { config } from '../config.js';
import { notifyAdmin } from './adminNotify.js';
import { notifyOwner } from './publisher.js';
import type { SessionManager } from './sessionManager.js';
import type { TenantContext } from './tenantContext.js';

export const WELCOME_TEXT = [
  '✅ *You’re connected!* Your assistant is now linked to this number and running.',
  '',
  'Type *.menu* in this chat to open your dashboard.',
  'A good order for the first steps: *Vendor groups* (pick the groups you buy from) → *Settings* (set your markup) → *Posting* (choose where items are posted).',
].join('\n');

/**
 * A customer's number has just connected for the first time: welcome them in their own chat and tell the admin.
 * The admin's own session is skipped (the admin already gets the "Bot online" note).
 */
export async function announceLinked(sessions: Pick<SessionManager, 'list'>, ctx: TenantContext): Promise<void> {
  if (ctx.tenant.number === config.adminNumber) return;
  await notifyOwner(ctx, 'welcome', WELCOME_TEXT);
  await notifyAdmin(sessions as SessionManager, `✅ *${ctx.id}* (${ctx.tenant.number}) is linked and online.`);
}
