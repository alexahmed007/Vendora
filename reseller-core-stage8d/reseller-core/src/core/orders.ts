import { releaseStock, reserveStock } from './stock.js';
import type { TenantContext } from './tenantContext.js';

export type OrderStatus = 'pending' | 'paid' | 'delivered' | 'cancelled';

export interface OrderLine {
  productId: string;
  title: string;
  qty: number;
  unitPrice: number;
}

export interface Order {
  id: string;
  /** Friendly number shown to the owner and the customer (#1001, #1002...). */
  number: number;
  customerId: string;
  customerName: string;
  /** Digits, when known (for a wa.me link). */
  phone: string | null;
  /** Where to message the customer. */
  chatId: string;
  lines: OrderLine[];
  subtotal: number;
  deliveryFee: number;
  total: number;
  address: string;
  note: string;
  status: OrderStatus;
  source: 'ai' | 'manual';
  createdAt: number;
  updatedAt: number;
  paidAt: number | null;
  deliveredAt: number | null;
  cancelledAt: number | null;
}

const orders = (ctx: TenantContext) => ctx.store('orders');
const meta = (ctx: TenantContext) => ctx.store('order_meta');

export const orderTotal = (lines: OrderLine[], deliveryFee: number) => {
  const subtotal = Math.round(lines.reduce((n, l) => n + l.qty * l.unitPrice, 0) * 100) / 100;
  return { subtotal, total: Math.round((subtotal + deliveryFee) * 100) / 100 };
};

async function nextNumber(ctx: TenantContext): Promise<number> {
  const next = (await meta(ctx).mutate('seq', (c: { n: number } | null) => ({ n: (c?.n ?? 1000) + 1 }))) as { n: number };
  return next.n;
}

export type Placed = { ok: true; order: Order; soldOut: string[] } | { ok: false; productId: string; title: string; available: number };

export interface NewOrder {
  customerId: string;
  customerName: string;
  phone: string | null;
  chatId: string;
  lines: OrderLine[];
  deliveryFee: number;
  address: string;
  note?: string;
  source: 'ai' | 'manual';
}

/**
 * Create an order and reserve its stock. If any line can't be reserved, nothing is kept (earlier lines are
 * given back) and the caller learns which item ran short and how many are left.
 */
export async function placeOrder(ctx: TenantContext, input: NewOrder, now = Date.now()): Promise<Placed> {
  const reserved: OrderLine[] = [];
  const soldOut: string[] = [];
  for (const line of input.lines) {
    const r = await reserveStock(ctx, line.productId, line.qty);
    if (!r.ok) {
      for (const done of reserved) await releaseStock(ctx, done.productId, done.qty);
      return { ok: false, productId: line.productId, title: line.title, available: r.available };
    }
    reserved.push(line);
    if (r.justSoldOut) soldOut.push(line.title);
  }
  const { subtotal, total } = orderTotal(input.lines, input.deliveryFee);
  const order: Order = {
    id: `o${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    number: await nextNumber(ctx),
    customerId: input.customerId, customerName: input.customerName, phone: input.phone, chatId: input.chatId,
    lines: input.lines, subtotal, deliveryFee: input.deliveryFee, total,
    address: input.address, note: input.note ?? '',
    status: 'pending', source: input.source,
    createdAt: now, updatedAt: now, paidAt: null, deliveredAt: null, cancelledAt: null,
  };
  await orders(ctx).set(order.id, order);
  return { ok: true, order, soldOut };
}

export async function getOrder(ctx: TenantContext, id: string): Promise<Order | null> {
  return ((await orders(ctx).get(id)) as Order | null) ?? null;
}

export async function listOrders(ctx: TenantContext, opts: { status?: OrderStatus[] } = {}): Promise<Order[]> {
  const all = Object.values(await orders(ctx).getAll()) as Order[];
  return all.filter((o) => !opts.status || opts.status.includes(o.status)).sort((a, b) => b.createdAt - a.createdAt || b.number - a.number);   // newest first; the order number breaks ties
}

export type StatusChange = { ok: true; order: Order } | { ok: false; reason: string };

/** pending -> paid -> delivered, or cancelled from pending/paid (stock goes back). Delivered orders are final. */
export async function setOrderStatus(ctx: TenantContext, id: string, to: OrderStatus, now = Date.now()): Promise<StatusChange> {
  const o = await getOrder(ctx, id);
  if (!o) return { ok: false, reason: 'That order no longer exists.' };
  if (o.status === to) return { ok: false, reason: `Already ${to}.` };
  if (o.status === 'delivered' || o.status === 'cancelled') return { ok: false, reason: `This order is already ${o.status}.` };
  if (to === 'pending') return { ok: false, reason: 'An order can’t go back to pending.' };

  const next: Order = { ...o, status: to, updatedAt: now };
  if (to === 'paid') next.paidAt = now;
  if (to === 'delivered') { next.deliveredAt = now; next.paidAt = o.paidAt ?? now; } // cash on delivery counts as paid on delivery
  if (to === 'cancelled') {
    next.cancelledAt = now;
    for (const l of o.lines) await releaseStock(ctx, l.productId, l.qty);
  }
  await orders(ctx).set(id, next);
  return { ok: true, order: next };
}

export async function setOrderNote(ctx: TenantContext, id: string, note: string): Promise<void> {
  await orders(ctx).patch(id, { note, updatedAt: Date.now() });
}

export const orderLinesText = (o: Pick<Order, 'lines'>): string => o.lines.map((l) => `${l.qty} × ${l.title}`).join(', ');
