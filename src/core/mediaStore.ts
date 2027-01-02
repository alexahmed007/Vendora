import { config } from '../config.js';
import { logLine } from './log.js';
import { downloadMedia, throughMediaGate } from './mediaDownload.js';
import type { TenantContext } from './tenantContext.js';
import type { MediaDescriptor } from '../lib/mediaInfo.js';

/**
 * The vendor's photos, saved in the customer's own database when an item arrives, so posting does not
 * depend on WhatsApp's link (which dies after a few days). Photos only (not videos). One record per
 * item, keyed by the item id, holding each photo as base64 (works on every storage backend).
 * The saved copy is removed as soon as the item is posted (or ignored / removed from the catalog).
 */

/** One saved photo: its position in the item's media list, its type and its bytes (base64). */
export interface StoredPhoto {
  i: number;
  mimetype: string;
  b64: string;
}

export interface StoredRecord {
  at: number;
  photos: StoredPhoto[];
}

const blobs = (ctx: TenantContext) => ctx.store('media_blobs');

/** Database records cannot hold links or video: only photos, and only up to STORED_MEDIA_MB per item. */
export async function storeMedia(
  ctx: TenantContext,
  productId: string,
  media: MediaDescriptor[],
  opts: { download?: (d: MediaDescriptor) => Promise<Buffer>; first?: { index: number; bytes: Buffer } } = {},
): Promise<number> {
  const download = opts.download ?? downloadMedia;
  const photos: StoredPhoto[] = [];
  let total = 0;
  for (let i = 0; i < media.length; i++) {
    const d = media[i];
    if (d?.type !== 'image') continue;
    try {
      const bytes = opts.first?.index === i ? opts.first.bytes : await throughMediaGate(() => download(d));
      if (!bytes?.length) continue;
      if (total + bytes.length > config.storedMediaMaxBytes) continue; // too big to keep: this photo falls back to the WhatsApp link
      total += bytes.length;
      photos.push({ i, mimetype: d.mimetype || 'image/jpeg', b64: bytes.toString('base64') });
    } catch (e) {
      logLine('warn', 'media.store', `photo ${i} of ${productId} not saved: ${(e as Error).message}`, { tenant: ctx.id, productId, error: (e as Error).message });
    }
  }
  if (photos.length === 0) return 0;
  await blobs(ctx).set(productId, { at: Date.now(), photos } satisfies StoredRecord);
  return photos.length;
}

/** Saved bytes for each media position of an item (null where nothing was saved). */
export async function loadStoredMedia(ctx: TenantContext, productId: string, count: number): Promise<Array<Buffer | null>> {
  const out: Array<Buffer | null> = new Array(count).fill(null);
  const rec = (await blobs(ctx).get(productId)) as StoredRecord | null;
  for (const p of rec?.photos ?? []) {
    if (p.i >= 0 && p.i < count && typeof p.b64 === 'string') out[p.i] = Buffer.from(p.b64, 'base64');
  }
  return out;
}

/** Remove the saved photos of an item (after it is posted, ignored, or removed). */
export async function deleteStoredMedia(ctx: TenantContext, productId: string): Promise<void> {
  await blobs(ctx).del(productId);
}
