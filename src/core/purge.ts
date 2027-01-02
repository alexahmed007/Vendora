import { getAdapter } from '../store/pluginStore.js';
import { tenantStore } from '../store/tenantStore.js';

/**
 * Every per-tenant table the code uses (`ctx.store('<name>')`) plus the WhatsApp login (`auth`). Deleting a customer
 * empties each of these. A test scans the source and fails if a new `ctx.store('<name>')` appears that is not listed
 * here, so a feature added later cannot quietly leave customer data behind.
 */
export const TENANT_NAMESPACES = [
  'auth', 'ai_chats', 'ai_log', 'ai_stats', 'assets', 'audience', 'bcast_jobs', 'bcast_meta', 'bcast_stats', 'catalog',
  'group_hints', 'leads', 'media_blobs', 'media_index', 'msg_index', 'order_meta', 'orders', 'phash_index', 'post_meta', 'post_stats', 'queue',
  'report_meta', 'sent_index', 'settings', 'subscribers', 'targets', 'vendors',
] as const;

export interface PurgeResult { tables: number; rows: number }

/**
 * Delete every row of every table that belongs to this tenant, then read each table back and refuse to call it done
 * if anything is left. Uses the storage adapter directly (not the store wrapper) so a database error is raised, never
 * swallowed: a failed delete must not look like a successful one. Safe to run again after a partial failure.
 * Tables are named t_<tenant>_<name>; tenant ids contain no underscore, so one customer's prefix can never match another's.
 */
export async function purgeTenantData(tenantId: string): Promise<PurgeResult> {
  const adapter = await getAdapter();
  let rows = 0;
  for (const ns of TENANT_NAMESPACES) {
    const table = tenantStore(tenantId, ns).physicalTable;
    const all = await adapter.getAll(table);
    for (const key of Object.keys(all)) { await adapter.del(table, key); rows++; }
    const left = Object.keys(await adapter.getAll(table));
    if (left.length) throw new Error(`could not remove ${left.length} record(s) from ${ns}`);
  }
  return { tables: TENANT_NAMESPACES.length, rows };
}
