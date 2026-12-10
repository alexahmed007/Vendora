import { captionTitle } from '../lib/productTitle.js';
import { getProduct } from './catalog.js';
import type { Product } from './catalog.js';
import type { TenantContext } from './tenantContext.js';

/**
 * Stock counts. An item is "tracked" when the reseller has set a number; orders reserve from it, an item
 * that reaches 0 turns into "sold out" by itself, and more stock puts it back on sale. Untracked items
 * (stock null) are never limited.
 */

const catalog = (ctx: TenantContext) => ctx.store('catalog');

export type Reserve = { ok: true; remaining: number | null; justSoldOut: boolean } | { ok: false; available: number };

/** Take `qty` units. Atomic per item, so two customers can't both buy the last one. */
export async function reserveStock(ctx: TenantContext, productId: string, qty: number): Promise<Reserve> {
  let result: Reserve = { ok: false, available: 0 };
  await catalog(ctx).mutate(productId, (cur: Product | null) => {
    if (!cur) { result = { ok: false, available: 0 }; return cur; }
    if (cur.status === 'soldout' && !cur.stockSoldOut) { result = { ok: false, available: 0 }; return cur; } // the vendor ran out
    if (cur.stock === null || cur.stock === undefined) { result = { ok: true, remaining: null, justSoldOut: false }; return cur; }
    if (cur.stock < qty) { result = { ok: false, available: cur.stock }; return cur; }
    const left = cur.stock - qty;
    const next: Product = { ...cur, stock: left, updatedAt: Date.now() };
    if (left === 0) { next.status = 'soldout'; next.stockSoldOut = true; }
    result = { ok: true, remaining: left, justSoldOut: left === 0 };
    return next;
  });
  return result;
}

/** Give units back (a cancelled order). Puts the item back on sale if it was sold out only because of stock. */
export async function releaseStock(ctx: TenantContext, productId: string, qty: number): Promise<void> {
  await catalog(ctx).mutate(productId, (cur: Product | null) => {
    if (!cur || cur.stock === null || cur.stock === undefined) return cur;
    const next: Product = { ...cur, stock: cur.stock + qty, updatedAt: Date.now() };
    if (next.stockSoldOut && next.stock! > 0) { next.status = 'posted'; next.stockSoldOut = false; }
    return next;
  });
}

/** Set (or stop tracking, with null) an item's stock. */
export async function setStock(ctx: TenantContext, productId: string, stock: number | null): Promise<Product | null> {
  await catalog(ctx).mutate(productId, (cur: Product | null) => {
    if (!cur) return cur;
    const next: Product = { ...cur, stock, updatedAt: Date.now() };
    if (stock === 0) { next.status = 'soldout'; next.stockSoldOut = true; }
    else if (next.stockSoldOut) { next.status = 'posted'; next.stockSoldOut = false; }
    return next;
  });
  return getProduct(ctx, productId);
}

/** Tracked items that are low (or out), for reports. */
export async function lowStock(ctx: TenantContext, threshold = 2): Promise<Array<{ id: string; title: string; stock: number }>> {
  const all = Object.values(await catalog(ctx).getAll()) as Product[];
  return all
    .filter((p) => p.stock !== null && p.stock !== undefined && p.stock <= threshold && p.status !== 'ignored' && p.status !== 'new')
    .map((p) => ({ id: p.id, title: captionTitle(p.rawCaption, 40), stock: p.stock as number }))
    .sort((a, b) => a.stock - b.stock);
}
