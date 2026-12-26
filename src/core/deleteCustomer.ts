import { deleteTenant, getTenant, patchTenant } from '../store/tenants.js';
import { isControlTenant, listPayments } from './billing.js';
import { purgeTenantData } from './purge.js';
import { clearWebAuth } from './webAuth.js';
import type { SessionManager } from './sessionManager.js';

export interface DeleteResult {
  id: string;
  wasRunning: boolean;
  /** The linked device was signed out of WhatsApp (it is gone from their phone's Linked devices). */
  loggedOut: boolean;
  rows: number;
  /** Payment records are the admin's own accounts and are kept (with the customer's id only). */
  keptPayments: number;
}

export interface DeleteDeps {
  /** Wait before the second pass, so a job that was already in flight when the session stopped cannot leave anything behind. */
  settleMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Delete a customer and everything the platform holds about them, in an order that is safe to interrupt:
 *  1. mark them paused (nothing can start, remind or message them while we work),
 *  2. sign the device out and stop the session,
 *  3. empty every table they own, wait, empty again and verify (catches work that was mid-flight),
 *  4. only then delete their record. If anything fails earlier the record remains, so running the command again finishes the job.
 * Never the control account.
 */
export async function deleteCustomer(sessions: Pick<SessionManager, 'removeTenant'>, id: string, deps: DeleteDeps = {}): Promise<DeleteResult> {
  const tenant = await getTenant(id);
  if (!tenant) throw new Error(`there is no customer "${id}"`);
  if (isControlTenant(tenant)) throw new Error('the control account (yours) cannot be deleted');

  await patchTenant(id, { status: 'paused' });
  const { wasRunning, loggedOut } = await sessions.removeTenant(id);
  let { rows } = await purgeTenantData(id);
  await (deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(deps.settleMs ?? 1_500);
  rows += (await purgeTenantData(id)).rows;
  await clearWebAuth(id); // web dashboard codes and sessions for this customer
  await deleteTenant(id);
  return { id, wasRunning, loggedOut, rows, keptPayments: (await listPayments(id)).length };
}
