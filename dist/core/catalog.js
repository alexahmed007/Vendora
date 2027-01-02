import { hammingDistance } from '../lib/perceptualHash.js';
import { deleteStoredMedia } from './mediaStore.js';
const catalog = (ctx) => ctx.store('catalog');
const mediaIndex = (ctx) => ctx.store('media_index');
const msgIndex = (ctx) => ctx.store('msg_index');
const phashIndex = (ctx) => ctx.store('phash_index');
export const newProductId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export async function saveProduct(ctx, p) {
    p.updatedAt = Date.now();
    await catalog(ctx).set(p.id, p);
}
export async function getProduct(ctx, id) {
    return (await catalog(ctx).get(id)) ?? null;
}
export async function listProducts(ctx, opts = {}) {
    const all = Object.values(await catalog(ctx).getAll());
    return all.filter((p) => !opts.status || p.status === opts.status).sort((a, b) => b.createdAt - a.createdAt);
}
export async function countByStatus(ctx) {
    const counts = { new: 0, approved: 0, queued: 0, posted: 0, soldout: 0, ignored: 0 };
    for (const p of Object.values(await catalog(ctx).getAll()))
        counts[p.status]++;
    return counts;
}
/** Register a product's fingerprints and source message ids so re-posts and replies can find it. */
export async function indexProduct(ctx, p) {
    await Promise.all([
        ...p.hashes.filter(Boolean).map((h) => mediaIndex(ctx).set(h, p.id)),
        ...p.sourceMessageIds.map((m) => msgIndex(ctx).set(m, p.id)),
        ...(p.phash ? [phashIndex(ctx).set(p.id, { hash: p.phash })] : []),
    ]);
}
/** The id of an existing product that shares any media fingerprint, if there is one. */
export async function findByHashes(ctx, hashes) {
    for (const h of hashes.filter(Boolean)) {
        const id = (await mediaIndex(ctx).get(h));
        if (id)
            return id;
    }
    return null;
}
export async function findByMessage(ctx, messageId) {
    return (await msgIndex(ctx).get(messageId)) ?? null;
}
/**
 * The existing item whose PHOTO looks the most like this fingerprint, when it is within maxDistance bits.
 * Ignored items are skipped. Returns the product id and how far apart the pictures are (0 = identical).
 */
export async function findSimilarPhoto(ctx, hash, maxDistance) {
    const all = (await phashIndex(ctx).getAll());
    let best = null;
    for (const [id, rec] of Object.entries(all)) {
        if (!rec?.hash)
            continue;
        const distance = hammingDistance(hash, rec.hash);
        if (distance <= maxDistance && (!best || distance < best.distance))
            best = { id, distance };
    }
    if (!best)
        return null;
    const product = await getProduct(ctx, best.id);
    return product && product.status !== 'ignored' ? best : null;
}
/** Keep the catalog bounded: drop old items and anything beyond the newest `maxItems`. Returns how many were removed. */
export async function pruneCatalog(ctx, maxAgeMs, maxItems) {
    const all = Object.values(await catalog(ctx).getAll()).sort((a, b) => b.createdAt - a.createdAt);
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
