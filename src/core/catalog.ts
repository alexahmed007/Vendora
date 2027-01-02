import type { PriceMatch } from '../lib/priceParser.js';
import type { MediaDescriptor } from '../lib/mediaInfo.js';
import { hammingDistance } from '../lib/perceptualHash.js';
import type { TenantContext } from './tenantContext.js';
import { deleteStoredMedia } from './mediaStore.js';

export type ProductStatus = 'new' | 'approved' | 'queued' | 'posted' | 'soldout' | 'ignored';

/** One vendor item: its photos/videos (as descriptors, never bytes), caption and parsed price. */
export interface Product {
  id: string;
  vendorChatId: string;
  vendorName: string;
  /** Digits of the vendor member who posted it. */
  sender: string;
  createdAt: number;
  updatedAt: number;
  status: ProductStatus;
  media: MediaDescriptor[];
  /** Media fingerprints (WhatsApp's SHA-256), used to recognise re-posts. */
  hashes: string[];
  rawCaption: string;
  parsed: PriceMatch[];
  /** The vendor's cost for this item (null if no price could be read). */
  cost: number | null;
  /** Reseller override of the selling price. */
  manualPrice: number | null;
  /** True when the price is missing, low-confidence, or the post was ambiguous. */
  needsReview: boolean;
  reposts: number;
  priceHistory: Array<{ at: number; cost: number }>;
  /** Vendor message ids that made up this item (used to match "sold out" replies). */
  sourceMessageIds: string[];
  /** When every target finished (set when status becomes 'posted'). */
  postedAt?: number | null;
  /** Why the last attempt failed, if it did. */
  postError?: string | null;
  /** Units in stock when the reseller tracks it (null/undefined = not tracked). Orders reserve from it. */
  stock?: number | null;
  /** Approved by the vendor's auto-approve switch rather than by the reseller (shown in the daily summary). */
  autoApproved?: boolean;
  /** True when the item is "sold out" because stock reached 0 (so more stock puts it back on sale). */
  stockSoldOut?: boolean;
  /** Difference hash of the first photo ("does this picture look like another item's?"). Absent when it could not be read. */
  phash?: string;
  /** Another product whose photo looks the same (set when a DIFFERENT vendor posts the same picture). The reseller decides. */
  duplicateOf?: string;
}

const catalog = (ctx: TenantContext) => ctx.store('catalog');
const mediaIndex = (ctx: TenantContext) => ctx.store('media_index');
const msgIndex = (ctx: TenantContext) => ctx.store('msg_index');
const phashIndex = (ctx: TenantContext) => ctx.store('phash_index');

export const newProductId = (): string => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export async function saveProduct(ctx: TenantContext, p: Product): Promise<void> {
  p.updatedAt = Date.now();
  await catalog(ctx).set(p.id, p);
}

export async function getProduct(ctx: TenantContext, id: string): Promise<Product | null> {
  return ((await catalog(ctx).get(id)) as Product | null) ?? null;
}

export async function listProducts(ctx: TenantContext, opts: { status?: ProductStatus } = {}): Promise<Product[]> {
  const all = Object.values(await catalog(ctx).getAll()) as Product[];
  return all.filter((p) => !opts.status || p.status === opts.status).sort((a, b) => b.createdAt - a.createdAt);
}

export async function countByStatus(ctx: TenantContext): Promise<Record<ProductStatus, number>> {
  const counts: Record<ProductStatus, number> = { new: 0, approved: 0, queued: 0, posted: 0, soldout: 0, ignored: 0 };
  for (const p of Object.values(await catalog(ctx).getAll()) as Product[]) counts[p.status]++;
  return counts;
}

/** Register a product's fingerprints and source message ids so re-posts and replies can find it. */
export async function indexProduct(ctx: TenantContext, p: Product): Promise<void> {
  await Promise.all([
    ...p.hashes.filter(Boolean).map((h) => mediaIndex(ctx).set(h, p.id)),
    ...p.sourceMessageIds.map((m) => msgIndex(ctx).set(m, p.id)),
    ...(p.phash ? [phashIndex(ctx).set(p.id, { hash: p.phash })] : []),
  ]);
}

/** The id of an existing product that shares any media fingerprint, if there is one. */
export async function findByHashes(ctx: TenantContext, hashes: string[]): Promise<string | null> {
  for (const h of hashes.filter(Boolean)) {
    const id = (await mediaIndex(ctx).get(h)) as string | null;
    if (id) return id;
  }
  return null;
}

export async function findByMessage(ctx: TenantContext, messageId: string): Promise<string | null> {
  return ((await msgIndex(ctx).get(messageId)) as string | null) ?? null;
}

/**
 * The existing item whose PHOTO looks the most like this fingerprint, when it is within maxDistance bits.
 * Ignored items are skipped. Returns the product id and how far apart the pictures are (0 = identical).
 */
export async function findSimilarPhoto(ctx: TenantContext, hash: string, maxDistance: number): Promise<{ id: string; distance: number } | null> {
  const all = (await phashIndex(ctx).getAll()) as Record<string, { hash?: string }>;
  let best: { id: string; distance: number } | null = null;
  for (const [id, rec] of Object.entries(all)) {
    if (!rec?.hash) continue;
    const distance = hammingDistance(hash, rec.hash);
    if (distance <= maxDistance && (!best || distance < best.distance)) best = { id, distance };
  }
  if (!best) return null;
  const product = await getProduct(ctx, best.id);
  return product && product.status !== 'ignored' ? best : null;
}

/** Keep the catalog bounded: drop old items and anything beyond the newest `maxItems`. Returns how many were removed. */
export async function pruneCatalog(ctx: TenantContext, maxAgeMs: number, maxItems: number): Promise<number> {
  const all = (Object.values(await catalog(ctx).getAll()) as Product[]).sort((a, b) => b.createdAt - a.createdAt);
  const cutoff = Date.now() - maxAgeMs;
  const doomed = all.filter((p, i) => p.createdAt < cutoff || i >= maxItems);
  for (const p of doomed) {
    await catalog(ctx).del(p.id);
    await deleteStoredMedia(ctx, p.id);
    await Promise.all([
      ...p.hashes.filter(Boolean).map((h) => mediaIndex(ctx).del(h)),
      ...p.sourceMessageIds.map((m) => msgIndex(ctx).del(m)),
      phashIndex(ctx).del(p.id),
    ]);
  }
  return doomed.length;
}
