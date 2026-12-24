import { advanceDraft, linesOf, nudgeText, shortage, startDraft, summaryText, type Draft, type FlowEnv } from '../lib/orderFlow.js';
import { formatMoney } from '../lib/pricingEngine.js';
import type { Inquiry } from './aicare.js';
import { orderLinesText, placeOrder } from './orders.js';
import { notifyOwner } from './publisher.js';
import type { TenantSettings } from './settings.js';
import type { TenantContext } from './tenantContext.js';

/**
 * Takes an order in a private chat: quantity, name, address, then a confirmation, using fixed questions
 * (no model), so it is predictable. The confirmed order is saved, its stock reserved, and the owner told.
 * Drafts live in memory for 30 minutes.
 */

interface Slot { draft: Draft; at: number; nudge: boolean }
const DRAFT_TTL_MS = 30 * 60_000;
const slots = new WeakMap<TenantContext, Map<string, Slot>>();
const mapOf = (ctx: TenantContext) => {
  let m = slots.get(ctx);
  if (!m) slots.set(ctx, (m = new Map()));
  return m;
};
const keyOf = (chatId: string, customerId: string) => `${chatId}|${customerId}`;

function live(ctx: TenantContext, key: string, now: number): Slot | undefined {
  const s = mapOf(ctx).get(key);
  if (s && now - s.at > DRAFT_TTL_MS) { mapOf(ctx).delete(key); return undefined; }
  return s;
}

export const hasActiveOrder = (ctx: TenantContext, chatId: string, customerId: string, now = Date.now()): boolean => Boolean(live(ctx, keyOf(chatId, customerId), now));

/** The owner started typing in that chat: drop any half-finished order there. */
export function clearOrderDrafts(ctx: TenantContext, chatId: string): void {
  for (const k of [...mapOf(ctx).keys()]) if (k.startsWith(`${chatId}|`)) mapOf(ctx).delete(k);
}

export interface OrderTurn {
  /** The reply to send, or null to carry on with the normal flow (a side question, or not an order at all). */
  reply: string | null;
  reason?: 'order-started' | 'order-step' | 'order-cancelled' | 'order-confirmed' | 'order-handoff' | 'order-soldout' | 'order-noroom';
  orderId?: string;
  /** Text to add after a normal answer, steering the customer back into their order. */
  nudge: string;
}

export interface OrderInput {
  text: string;
  /** The item the customer means, when known. */
  item: { productId: string; title: string; unitPrice: number | null; stock: number | null; soldOut: boolean; /** Named in THIS message (or by replying to a post), not merely remembered from earlier: only such an item can be added to an open order. */ fresh: boolean } | null;
  /** The customer is saying yes to something the assistant just offered. */
  startsOrder: boolean;
  settings: TenantSettings;
  now: number;
}

export async function orderTurn(ctx: TenantContext, q: Inquiry, i: OrderInput): Promise<OrderTurn> {
  const key = keyOf(q.chatId, q.customerId);
  const env: FlowEnv = { pushName: q.customerName, deliveryFee: i.settings.deliveryFee, symbol: i.settings.currencySymbol };
  const slot = live(ctx, key, i.now);

  // ── a conversation is already going ──
  if (slot) {
    // A question in the middle of an order is answered normally, then the customer is steered back.
    if (i.text.includes('?') && slot.draft.step !== 'confirm') {
      slot.nudge = true;
      return { reply: null, nudge: nudgeText(slot.draft) };
    }
    const r = advanceDraft(slot.draft, i.text, env, i.item?.fresh ? i.item : null);
    if (r.event === 'cancelled' || r.event === 'handoff') {
      mapOf(ctx).delete(key);
      return { reply: r.reply, reason: r.event === 'cancelled' ? 'order-cancelled' : 'order-handoff', nudge: '' };
    }
    if (r.event === 'confirmed') return confirmOrder(ctx, q, slot, env, i, key);
    slot.draft = r.draft!;
    slot.at = i.now;
    return { reply: r.reply, reason: 'order-step', nudge: '' };
  }

  // ── start one ──
  if (!i.startsOrder || q.channel === 'group') return { reply: null, nudge: '' };
  if (!i.settings.aiTakeOrders || !i.item || i.item.unitPrice === null) return { reply: null, nudge: '' }; // not enough to take an order: the owner will
  if (i.item.soldOut || i.item.stock === 0) return { reply: `Sorry, the ${i.item.title} is sold out right now 🙏 I’ll let the owner know you’re interested.`, reason: 'order-soldout', nudge: '' };

  const r = startDraft({ productId: i.item.productId, title: i.item.title, unitPrice: i.item.unitPrice, stock: i.item.stock }, i.text, env);
  mapOf(ctx).set(key, { draft: r.draft!, at: i.now, nudge: false });
  return { reply: r.reply, reason: 'order-started', nudge: '' };
}

async function confirmOrder(ctx: TenantContext, q: Inquiry, slot: Slot, env: FlowEnv, i: OrderInput, key: string): Promise<OrderTurn> {
  const d = slot.draft;
  const fee = d.address === 'Pickup' ? 0 : env.deliveryFee;
  const placed = await placeOrder(ctx, {
    customerId: q.customerId, customerName: d.name, phone: q.customerPhone, chatId: q.chatId,
    lines: linesOf(d).map((l) => ({ productId: l.productId, title: l.title, qty: l.qty, unitPrice: l.unitPrice })),
    deliveryFee: fee, address: d.address, source: 'ai',
  }, i.now);

  if (!placed.ok) {
    // someone else took stock while this customer was typing: ask again for that item, or carry on without it
    const again = shortage(d, placed.productId, placed.available, env);
    if (again) {
      slot.draft = again.draft!;
      slot.at = i.now;
      return { reply: again.reply, reason: placed.available > 0 ? 'order-noroom' : 'order-step', nudge: '' };
    }
    mapOf(ctx).delete(key);
    return { reply: `Sorry, the ${placed.title} just sold out 🙏 I’ve let the owner know.`, reason: 'order-soldout', nudge: '' };
  }

  mapOf(ctx).delete(key);
  const o = placed.order;
  const money = (n: number) => formatMoney(n, env.symbol);
  await notifyOwner(ctx, `order:${o.id}`,
    `🛒 *New order #${o.number}*\n${orderLinesText(o)} · ${money(o.subtotal)}${o.deliveryFee ? ` + delivery ${money(o.deliveryFee)}` : ''} = *${money(o.total)}*\n` +
    `Customer: ${o.customerName}${q.customerPhone ? ` (+${q.customerPhone})` : ''}\nAddress: ${o.address}${q.customerPhone ? `\nReply to them: https://wa.me/${q.customerPhone}` : ''}\nManage it: .menu → Orders`);
  for (const title of placed.soldOut) await notifyOwner(ctx, `soldout:${title}`, `📦 *${title}* is now sold out (stock reached 0).`);

  const pay = i.settings.paymentInfo.trim();
  const reply = `✅ *Order #${o.number} received!*\n${orderLinesText(o)} · Total *${money(o.total)}*.\n` + (pay ? `\n💳 Payment details:\n${pay}\n\nSend your payment screenshot here once done, and the owner will confirm.` : 'The owner will confirm availability and send you the payment details shortly.');
  return { reply, reason: 'order-confirmed', orderId: o.id, nudge: '' };
}

export { summaryText };
