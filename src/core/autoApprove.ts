import { countByStatus, getProduct, saveProduct, type Product } from './catalog.js';
import { approveItems } from './approve.js';
import { getSettings } from './settings.js';
import { listTargets } from './targets.js';
import type { TenantContext } from './tenantContext.js';
import type { VendorSource } from './vendors.js';

export type AutoApproveResult =
  | { approved: true }
  | { approved: false; reason: 'vendor-not-trusted' | 'not-new' | 'possible-duplicate' | 'unsure-price' | 'posting-off' | 'no-targets' | 'queue-full' };

/**
 * A trusted vendor's new item goes straight to the posting queue, but only when it is safe to:
 *  · the price was read with confidence (never an unsure or missing price),
 *  · its photo does not look like an item already in the catalog (another vendor's copy waits for the reseller),
 *  · posting is switched on and there is somewhere to post,
 *  · the waiting line is not already long (a big dump from one vendor must not turn into stale posts days later).
 * Anything else stays under "new items" for the reseller, exactly as if auto-approve were off.
 * Approving only queues the item: the daily limit, the gaps and the quiet hours still decide when it goes out.
 */
export async function maybeAutoApprove(ctx: TenantContext, product: Product, vendor: VendorSource): Promise<AutoApproveResult> {
  if (!vendor.autoApprove) return { approved: false, reason: 'vendor-not-trusted' };
  if (product.status !== 'new') return { approved: false, reason: 'not-new' };
  if (product.duplicateOf) return { approved: false, reason: 'possible-duplicate' };
  if (product.needsReview || product.cost === null || !(product.cost > 0)) return { approved: false, reason: 'unsure-price' };

  const settings = await getSettings(ctx);
  if (!settings.postingEnabled) return { approved: false, reason: 'posting-off' };
  if (!settings.postToStatus && !(await listTargets(ctx)).some((t) => t.enabled)) return { approved: false, reason: 'no-targets' };
  const counts = await countByStatus(ctx);
  if (counts.approved + counts.queued >= settings.autoApproveMaxPending) return { approved: false, reason: 'queue-full' };

  const fresh = (await getProduct(ctx, product.id)) ?? product;
  fresh.autoApproved = true;
  await saveProduct(ctx, fresh);
  await approveItems(ctx, [fresh.id]);
  return { approved: true };
}
