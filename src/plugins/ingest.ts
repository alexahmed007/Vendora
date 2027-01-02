import { config } from '../config.js';
import {
  findByHashes, findByMessage, findSimilarPhoto, getProduct, indexProduct, newProductId, pruneCatalog, saveProduct, type Product,
} from '../core/catalog.js';
import { dhash } from '../core/imageTools.js';
import { logLine } from '../core/log.js';
import { count } from '../core/metrics.js';
import { maybeAutoApprove } from '../core/autoApprove.js';
import type { IncomingMessage } from '../core/message.js';
import { definePlugin } from '../core/plugin.js';
import { downloadMedia, throughMediaGate } from '../core/mediaDownload.js';
import { storeMedia } from '../core/mediaStore.js';
import type { TenantContext } from '../core/tenantContext.js';
import type { MediaDescriptor } from '../lib/mediaInfo.js';
import type { PriceMatch } from '../lib/priceParser.js';
import { getTarget } from '../core/targets.js';
import { flushHints, noteHint } from '../core/groupHints.js';
import { getSettings } from '../core/settings.js';
import { addPerson, addVendor, getVendor, listVendors, normalizePhone, personKey, removeVendor, type VendorSource } from '../core/vendors.js';
import { addGroupsByName } from '../ui/groupPicker.js';
import { AlbumGrouper, type GroupItem, type ItemGroup } from '../lib/albumGrouper.js';
import { albumExpected, mediaOf } from '../lib/mediaInfo.js';
import { parsePrices, pickPrimary } from '../lib/priceParser.js';
import { detectStockSignal } from '../lib/stockSignals.js';

/**
 * Turns vendor-group posts into catalog items: groups photos + caption per product, reads the
 * price, recognises re-posts and "sold out" replies. It never posts anything itself.
 */

export type IngestResult =
  | { kind: 'created'; productId: string; autoApproved?: true; duplicateOf?: string }
  | { kind: 'repost'; productId: string; priceChanged: boolean }
  | { kind: 'stock'; productId: string; signal: 'soldout' | 'restock' }
  | { kind: 'ignored' };

const groupers = new WeakMap<TenantContext, AlbumGrouper>();
export function grouperFor(ctx: TenantContext): AlbumGrouper {
  let g = groupers.get(ctx);
  if (!g) groupers.set(ctx, (g = new AlbumGrouper({ quietMs: config.albumQuietMs, burstMs: config.albumBurstMs })));
  return g;
}

/** Update an existing item from a re-post (same photo again). Shared by the exact-hash and visual-duplicate paths. */
async function applyRepost(
  ctx: TenantContext,
  existing: Product,
  caption: string,
  parsed: PriceMatch[],
  primary: ReturnType<typeof pickPrimary>,
  messageIds: string[],
  newHashes: string[],
  media: MediaDescriptor[],
  download?: (d: MediaDescriptor) => Promise<Buffer>,
): Promise<{ priceChanged: boolean }> {
  existing.reposts++;
  existing.sourceMessageIds.push(...messageIds);
  existing.hashes = [...new Set([...existing.hashes, ...newHashes.filter(Boolean)])];
  // A re-post carries a fresh upload: use its media details and save its photos, so the item can be posted again later.
  if (media.length > 0) {
    existing.media = media;
    await storeMedia(ctx, existing.id, media, { download }).catch((e) => logLine('warn', 'media.store', `photos of ${existing.id} not saved: ${(e as Error).message}`, { tenant: ctx.id, productId: existing.id, error: (e as Error).message }));
  }
  let priceChanged = false;
  if (primary && primary.value !== existing.cost) {
    priceChanged = existing.cost !== null;
    existing.priceHistory.push({ at: Date.now(), cost: primary.value });
    existing.cost = primary.value;
    existing.parsed = parsed;
    existing.rawCaption = caption || existing.rawCaption;
    existing.needsReview = primary.confidence === 'low';
  }
  if (existing.status === 'soldout') existing.status = 'new'; // vendor is selling it again
  await saveProduct(ctx, existing);
  await indexProduct(ctx, existing);
  count('items_repost');
  logLine('info', 'item.repost', `re-post of ${existing.id}`, { tenant: ctx.id, productId: existing.id, priceChanged });
  return { priceChanged };
}

/** Turn one closed group into a product, a re-post update, or a stock update. */
export async function processGroup(ctx: TenantContext, g: ItemGroup, deps: { download?: (d: MediaDescriptor) => Promise<Buffer> } = {}): Promise<IngestResult> {
  const vendor = await getVendor(ctx, g.chatId);
  if (!vendor || !vendor.enabled) return { kind: 'ignored' };

  // Text only: a "sold out" / "restocked" reply to an earlier post.
  if (g.media.length === 0) {
    const signal = detectStockSignal(g.caption);
    if (!signal || !g.quotedId) return { kind: 'ignored' };
    const id = await findByMessage(ctx, g.quotedId);
    const product = id ? await getProduct(ctx, id) : null;
    if (!product) return { kind: 'ignored' };
    if (signal === 'soldout') product.status = 'soldout';
    else if (product.status === 'soldout') product.status = 'new';
    await saveProduct(ctx, product);
    return { kind: 'stock', productId: product.id, signal };
  }

  const parsed = parsePrices(g.caption);
  const primary = pickPrimary(parsed);
  const hashes = [...new Set(g.media.map((m) => m.sha).filter(Boolean))];
  const messageIds = g.items.map((i) => i.id);

  // The same photo again: update the existing item instead of creating a duplicate.
  const dupId = await findByHashes(ctx, hashes);
  const existing = dupId ? await getProduct(ctx, dupId) : null;
  if (existing) {
    const { priceChanged } = await applyRepost(ctx, existing, g.caption, parsed, primary, messageIds, hashes, g.media, deps.download);
    return { kind: 'repost', productId: existing.id, priceChanged };
  }

  // The picture may be the same even when WhatsApp's file hash differs (re-compressed, re-uploaded, forwarded again):
  // compare visual fingerprints. Same vendor = a re-post; another vendor = flagged for the reseller, never auto-approved.
  let phash: string | undefined;
  let duplicateOf: string | undefined;
  const firstImage = g.media.find((m) => m.type === 'image');
  const firstIndex = firstImage ? g.media.indexOf(firstImage) : -1;
  let firstBytes: Buffer | undefined;
  if (firstImage) {
    try {
      const download = deps.download ?? downloadMedia;
      firstBytes = await throughMediaGate(() => download(firstImage));
      phash = await dhash(firstBytes);
    } catch (e) {
      logLine('warn', 'ingest.fingerprint', `photo fingerprint skipped: ${(e as Error).message}`, { tenant: ctx.id, error: (e as Error).message });
    }
  }
  if (phash) {
    const similar = await findSimilarPhoto(ctx, phash, config.phashMaxDistance);
    const other = similar ? await getProduct(ctx, similar.id) : null;
    if (other && other.vendorChatId === g.chatId) {
      other.phash ??= phash;
      const { priceChanged } = await applyRepost(ctx, other, g.caption, parsed, primary, messageIds, hashes, g.media, deps.download);
      return { kind: 'repost', productId: other.id, priceChanged };
    }
    if (other) duplicateOf = other.id;
  }

  const now = Date.now();
  const product: Product = {
    id: newProductId(),
    vendorChatId: g.chatId,
    vendorName: vendor.name,
    sender: g.sender,
    createdAt: now,
    updatedAt: now,
    status: 'new',
    media: g.media,
    hashes,
    rawCaption: g.caption,
    parsed,
    cost: primary?.value ?? null,
    manualPrice: null,
    needsReview: !primary || primary.confidence === 'low',
    reposts: 0,
    priceHistory: primary ? [{ at: now, cost: primary.value }] : [],
    sourceMessageIds: messageIds,
    ...(phash ? { phash } : {}),
    ...(duplicateOf ? { duplicateOf } : {}),
  };
  await saveProduct(ctx, product);
  await indexProduct(ctx, product);
  // Save the photos now, while the vendor's upload is fresh; posting can then use these bytes after the WhatsApp link dies.
  await storeMedia(ctx, product.id, g.media, {
    download: deps.download,
    ...(firstBytes && firstIndex >= 0 ? { first: { index: firstIndex, bytes: firstBytes } } : {}),
  }).catch((e) => logLine('warn', 'media.store', `photos of ${product.id} not saved: ${(e as Error).message}`, { tenant: ctx.id, productId: product.id, error: (e as Error).message }));
  count('items_created');
  if (duplicateOf) {
    count('items_duplicate');
    logLine('info', 'item.duplicate', `new item ${product.id} has the same photo as ${duplicateOf}`, { tenant: ctx.id, productId: product.id, duplicateOf });
  }
  if (vendor.autoApprove && !duplicateOf) {
    const r = await maybeAutoApprove(ctx, product, vendor).catch((e) => { logLine('error', 'item.auto_approve_failed', `auto-approve: ${(e as Error).message}`, { tenant: ctx.id, productId: product.id, error: (e as Error).message }); return null; });
    if (r?.approved) {
      logLine('info', 'item.created', `new item ${product.id}`, { tenant: ctx.id, productId: product.id, autoApproved: true });
      return { kind: 'created', productId: product.id, autoApproved: true };
    }
  }
  if (!duplicateOf) logLine('info', 'item.created', `new item ${product.id}`, { tenant: ctx.id, productId: product.id });
  return duplicateOf ? { kind: 'created', productId: product.id, duplicateOf } : { kind: 'created', productId: product.id };
}

/** Close and process every group that has gone quiet. Exported so tests (and shutdown) can drive it. */
export async function sweep(ctx: TenantContext, now = Date.now()): Promise<IngestResult[]> {
  const results: IngestResult[] = [];
  for (const g of grouperFor(ctx).sweep(now)) {
    results.push(await processGroup(ctx, g).catch((e) => { logLine('error', 'ingest', `ingest: ${(e as Error).message}`, { tenant: ctx.id, error: (e as Error).message }); return { kind: 'ignored' } as IngestResult; }));
  }
  return results;
}

/**
 * Status posts and direct messages from vendors the reseller added BY NUMBER (never anyone else), once the reseller has
 * switched this on. They go through exactly the same path as a group post. A vendor's direct messages are consumed here so
 * the assistant never mistakes a vendor for a customer and answers them; everybody else's messages are left alone.
 * Only a sender whose phone number WhatsApp reveals can be matched (a hidden @lid identity is treated as a stranger).
 */
async function fromPerson(m: IncomingMessage): Promise<boolean | void> {
  if (!(await getSettings(m.ctx)).intakeStatusDm) return;
  let vendor: VendorSource | null = null;
  for (const id of m.userIds) { vendor = await getVendor(m.ctx, personKey(id)); if (vendor) break; }
  if (!vendor) return;
  const mine = !m.isStatus;                          // their direct messages are not customer questions
  if (!vendor.enabled) return mine ? true : undefined;
  const media = mediaOf(m.content);
  const expected = albumExpected(m.content);
  if (!media && !m.text && !expected) return mine ? true : undefined;
  const item: GroupItem = { id: m.id, at: m.timestamp, text: m.text, media, quotedId: m.quotedId, expected: expected ?? undefined };
  // Status and direct messages are kept apart (their own "sender" key) so a photo in one is not glued to a caption in the other.
  for (const g of grouperFor(m.ctx).add(vendor.chatId, m.isStatus ? 'status' : 'dm', item)) {
    await processGroup(m.ctx, g).catch((e) => logLine('error', 'ingest', `ingest: ${(e as Error).message}`, { tenant: m.ctx.id, error: (e as Error).message }));
  }
  return mine ? true : undefined;
}

export default definePlugin({
  name: 'ingest',
  priority: 20,

  async onMessage(m) {
    if (m.fromMe) return;
    if (!m.isGroup) return fromPerson(m);          // a Status post or a direct message

    const vendor = await getVendor(m.ctx, m.chatId);
    if (!vendor?.enabled) {
      // Not a source (yet): remember that this group posts priced photos, so the picker can suggest it.
      if (!vendor && mediaOf(m.content) && parsePrices(m.text).length > 0) noteHint(m.ctx, m.chatId);
      return;
    }

    const media = mediaOf(m.content);
    const expected = albumExpected(m.content);
    if (!media && !m.text && !expected) return; // stickers, audio, reactions...

    const item: GroupItem = { id: m.id, at: m.timestamp, text: m.text, media, quotedId: m.quotedId, expected: expected ?? undefined };
    for (const g of grouperFor(m.ctx).add(m.chatId, m.userId, item)) {
      await processGroup(m.ctx, g).catch((e) => logLine('error', 'ingest', `ingest: ${(e as Error).message}`, { tenant: m.ctx.id, error: (e as Error).message }));
    }
    // Never consume: later hooks may still look at the message.
  },

  onTenantStop(ctx) {
    // Don't lose half-collected items when a session stops.
    for (const g of grouperFor(ctx).flushAll()) void processGroup(ctx, g).catch(() => undefined);
    void flushHints(ctx).catch(() => undefined);
  },

  schedules: [
    { name: 'sweep', everyMs: 5_000, run: async (ctx) => void (await sweep(ctx)) },
    { name: 'hints', everyMs: 2 * 60_000, runWhenOffline: true, run: async (ctx) => void (await flushHints(ctx)) },
    { name: 'prune', everyMs: 6 * 60 * 60_000, runWhenOffline: true, run: async (ctx) => void (await pruneCatalog(ctx, config.catalogMaxAgeMs, config.catalogMaxItems)) },
  ],

  commands: [
    {
      name: 'source',
      description: 'Vendors: .source add [name] | person <number> [name] | remove | list',
      cooldownMs: 1_500,
      interactive: true,
      run: async (c) => {
        const [sub = 'list', ...rest] = c.args;
        switch (sub.toLowerCase()) {
          case 'add': {
            // Vendors usually lock their groups, so you can't type in them: from anywhere else, pick from your group list.
            if (!c.isGroup) return void (await addGroupsByName(c, 'source', rest.join(' ').trim()));
            if (await getTarget(c.ctx, c.chatId)) return void (await c.replyPrivate('That group is one of your posting groups, so it can’t also be a vendor source.'));
            let name = rest.join(' ').trim();
            if (!name) {
              try { name = (await c.ctx.groupMetadata(c.chatId))?.subject ?? ''; } catch { /* use the id */ }
            }
            const v = await addVendor(c.ctx, c.chatId, name);
            await c.replyPrivate(`✅ *${v.name}* is now a vendor source. New posts there will appear under Items in your dashboard (.menu).`);
            return;
          }
          case 'person': {
            if (!(await getSettings(c.ctx)).intakeStatusDm) return void (await c.replyPrivate('Turn on “Status & DM vendors” first: .menu → Settings.'));
            const phone = normalizePhone(rest[0] ?? '');
            if (!phone) return void (await c.replyPrivate('Send the number with the country code first, digits only: .source person 2348031234567 Ada Fabrics'));
            if (phone === c.ctx.tenant.number) return void (await c.replyPrivate('That is your own number.'));
            const v = await addPerson(c.ctx, phone, rest.slice(1).join(' ').trim());
            await c.replyPrivate(`✅ *${v.name}* (+${phone}) is now a vendor. Their Status posts and direct messages to you will appear under Items.`);
            return;
          }
          case 'remove':
          case 'rm':
          case 'delete': {
            if (!c.isGroup) return void (await c.replyPrivate('Remove a vendor from .menu → Vendor groups.'));
            const had = await removeVendor(c.ctx, c.chatId);
            await c.replyPrivate(had ? '🗑️ This group is no longer a vendor source.' : 'This group wasn’t a vendor source.');
            return;
          }
          default: {
            const all = await listVendors(c.ctx);
            await c.replyPrivate(
              all.length
                ? `*Vendor groups*\n${all.map((v) => `• ${v.name}${v.enabled ? '' : ' (off)'}${v.markupPercent !== null ? ` · markup ${v.markupPercent}%` : ''}`).join('\n')}`
                : 'No vendor groups yet. Type *.source add* (or .menu → Vendor groups → Add vendor groups) and pick them from your list.',
            );
          }
        }
      },
    },
  ],
});
