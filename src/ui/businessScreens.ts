import { config } from '../config.js';
import { buildDigest, addSubscriber, broadcastProgress, createBroadcast, listSubscribers, removeSubscriber, type Subscriber } from '../core/broadcast.js';
import { getProduct, listProducts, saveProduct, type Product } from '../core/catalog.js';
import { getOrder, listOrders, orderLinesText, placeOrder, setOrderNote, setOrderStatus, type Order } from '../core/orders.js';
import { formatReport, gatherReport, type ReportKind } from '../core/reports.js';
import { renderProduct } from '../core/render.js';
import { getSettings, updateSettings } from '../core/settings.js';
import { setStock } from '../core/stock.js';
import type { TenantContext } from '../core/tenantContext.js';
import { getVendor } from '../core/vendors.js';
import { parseTierText, describeTiers } from '../lib/tierText.js';
import { bandPrice, formatMoney, resalePrice } from '../lib/pricingEngine.js';
import { captionTitle } from '../lib/productTitle.js';
import { searchProducts } from '../lib/productSearch.js';
import { askNumber, askText, askValue, back, go, replace, stay, type ScreenMap } from './appUi.js';
import { rulesFor } from '../core/render.js';

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const PAGE = 6;
/** Digits of an international number (no leading 0: that is a local format WhatsApp can't deliver to), or null. */
export const intlPhone = (t: string): string | null => { const d = t.replace(/\D/g, ''); return d.length >= 8 && d.length <= 15 && !d.startsWith('0') ? d : null; };
const ago = (ts: number) => {
  const m = Math.max(0, Math.round((Date.now() - ts) / 60_000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const ICON = { pending: '⏳', paid: '💰', delivered: '✅', cancelled: '❌' } as const;
const VISIBLE = new Set(['posted', 'queued', 'approved', 'soldout']);
const titleOf = (p: Product) => captionTitle(p.rawCaption, 50);   // never the vendor's price: orders, digests and customer messages use this

/** Message the customer on their order chat. Returns whether it went out. */
async function messageCustomer(ctx: TenantContext, o: Order, text: string): Promise<boolean> {
  const sock = ctx.trySock();
  if (!sock || !o.chatId) return false;
  return sock.sendMessage(o.chatId, { text }).then(() => true, () => false);
}

async function visibleProducts(ctx: TenantContext): Promise<Product[]> {
  return (await listProducts(ctx)).filter((p) => VISIBLE.has(p.status));
}

export const businessScreens: ScreenMap = {
  // ═══ orders ═══════════════════════════════════════════════════════════════
  orders: {
    async view({ ctx }, p: { tab: 'open' | 'history'; page: number }) {
      const s = await getSettings(ctx);
      const all = await listOrders(ctx, { status: p.tab === 'open' ? ['pending', 'paid'] : ['delivered', 'cancelled'] });
      const pages = Math.max(1, Math.ceil(all.length / PAGE));
      const page = Math.min(Math.max(0, p.page), pages - 1);
      const options = all.slice(page * PAGE, page * PAGE + PAGE).map((o) => ({
        label: `#${o.number} · ${cut(o.customerName || o.customerId, 18)}`,
        value: `o:${o.id}`,
        description: `${ICON[o.status]} ${o.status} · ${cut(orderLinesText(o), 26)} · ${formatMoney(o.total, s.currencySymbol)} · ${ago(o.createdAt)}`,
      }));
      if (page > 0) options.push({ label: '⬅️ Previous page', value: `page:${page - 1}`, description: '' });
      if (page < pages - 1) options.push({ label: '➡️ Next page', value: `page:${page + 1}`, description: '' });
      options.push({ label: '➕ New order', value: 'new', description: 'Log an order you took yourself' });
      options.push({ label: p.tab === 'open' ? '📜 Past orders' : '📬 Open orders', value: 'tab', description: '' });
      const value = all.reduce((n, o) => n + o.total, 0);
      return {
        title: p.tab === 'open' ? 'Open orders' : 'Past orders',
        text: all.length ? `${all.length} order${all.length === 1 ? '' : 's'}${p.tab === 'open' ? ` · ${formatMoney(value, s.currencySymbol)} to collect` : ''} · page ${page + 1} of ${pages}` : p.tab === 'open' ? 'No open orders. When the assistant takes an order, or you add one, it appears here.' : 'No past orders yet.',
        options,
      };
    },
    select(value, _app, p: { tab: 'open' | 'history'; page: number }) {
      if (value.startsWith('o:')) return go('order', { id: value.slice(2) });
      if (value.startsWith('page:')) return replace('orders', { ...p, page: Number(value.slice(5)) });
      if (value === 'tab') return replace('orders', { tab: p.tab === 'open' ? 'history' : 'open', page: 0 });
      if (value === 'new') return go('neworder', {});
      return stay();
    },
  },

  order: {
    async view({ ctx }, p: { id: string }) {
      const o = await getOrder(ctx, p.id);
      if (!o) return { title: 'Order', text: 'This order no longer exists.', options: [] };
      const s = await getSettings(ctx);
      const m = (n: number) => formatMoney(n, s.currencySymbol);
      const text = [
        `${ICON[o.status]} *${o.status}* · ${o.source === 'ai' ? 'taken by the assistant' : 'added by you'} · ${ago(o.createdAt)}`,
        `Customer: ${o.customerName || o.customerId}${o.phone ? ` (+${o.phone})` : ''}`,
        o.phone ? `Chat: https://wa.me/${o.phone}` : '',
        `Items: ${orderLinesText(o)} — ${m(o.subtotal)}`,
        o.deliveryFee ? `Delivery: ${m(o.deliveryFee)}` : '',
        `*Total: ${m(o.total)}*`,
        `Address: ${o.address || '(none)'}`,
        o.note ? `Note: ${o.note}` : '',
      ].filter(Boolean).join('\n');
      const options = [];
      if (o.status === 'pending') options.push({ label: '✅ Mark as paid', value: 'paid' });
      if (o.status === 'pending' || o.status === 'paid') options.push({ label: '🚚 Mark as delivered', value: 'delivered' });
      if (o.status === 'pending' && s.paymentInfo.trim() && o.chatId) options.push({ label: '💳 Send payment details', value: 'pay', description: 'To the customer' });
      options.push({ label: '📝 Add a note', value: 'note' });
      if (o.status === 'pending' || o.status === 'paid') options.push({ label: '❌ Cancel this order', value: 'cancel', description: 'Stock is returned' });
      return { title: `Order #${o.number}`, text, options };
    },
    async select(value, app, p: { id: string }) {
      const { ctx } = app;
      const o = await getOrder(ctx, p.id);
      if (!o) return back();
      const s = await getSettings(ctx);
      if (value === 'paid' || value === 'delivered') {
        const r = await setOrderStatus(ctx, o.id, value);
        if (!r.ok) return stay(`⚠️ ${r.reason}`);
        let told = false;
        if (s.orderUpdates) {
          told = await messageCustomer(ctx, r.order, value === 'paid'
            ? `✅ We’ve received your payment for order #${o.number}. Thank you! We’ll arrange your delivery shortly.`
            : `🚚 Your order #${o.number} has been delivered or is on its way. Thank you for shopping with ${s.brandName || 'us'}! 🙏`);
        }
        return stay(`${value === 'paid' ? '💰 Marked as paid.' : '✅ Marked as delivered.'}${told ? ' The customer was told.' : ''}`);
      }
      if (value === 'pay') {
        const ok = await messageCustomer(ctx, o, `💳 *Order #${o.number}* — total ${formatMoney(o.total, s.currencySymbol)}\n${s.paymentInfo.trim()}\n\nSend your payment screenshot here once done.`);
        return stay(ok ? '💳 Payment details sent to the customer.' : '⚠️ I couldn’t reach the customer right now.');
      }
      if (value === 'note') {
        const n = await askText(app, 'Write a note for this order (only you see it):', 200);
        if (n === null) return stay('Cancelled.');
        await setOrderNote(ctx, o.id, n);
        return stay('📝 Note saved.');
      }
      if (value === 'cancel') return go('ordercancel', { id: o.id });
      return stay();
    },
  },

  ordercancel: {
    async view({ ctx }, p: { id: string }) {
      const o = await getOrder(ctx, p.id);
      return { title: 'Cancel order', text: o ? `Cancel order #${o.number} (${orderLinesText(o)})? The stock goes back on sale.` : 'This order no longer exists.', options: o ? [{ label: '✅ Yes, cancel it', value: 'yes' }] : [] };
    },
    async select(value, app, p: { id: string }) {
      if (value !== 'yes') return stay();
      const r = await setOrderStatus(app.ctx, p.id, 'cancelled');
      app.notice = r.ok ? '❌ Order cancelled and stock returned.' : `⚠️ ${r.reason}`;
      return back();
    },
  },

  neworder: {
    async view({ ctx }, p: { ids?: string[] }) {
      if (!p.ids) return { title: 'New order', text: 'Log an order you took yourself (by phone, in person, or in a chat). First find the item.', options: [{ label: '🔎 Search for the item', value: 'search' }] };
      const s = await getSettings(ctx);
      const options = [];
      for (const id of p.ids) {
        const prod = await getProduct(ctx, id);
        if (!prod) continue;
        const r = renderProduct(prod, s, await getVendor(ctx, prod.vendorChatId));
        options.push({ label: cut(titleOf(prod), 34), value: `p:${id}`, description: r.price !== null ? formatMoney(r.price, s.currencySymbol) : 'no price' });
      }
      options.push({ label: '🔎 Search again', value: 'search', description: '' });
      return { title: 'New order', text: 'Which item?', options };
    },
    async select(value, app) {
      const { ctx } = app;
      if (value === 'search') {
        const q = await askText(app, 'Type part of the item’s name:', 80);
        if (q === null) return stay('Cancelled.');
        const all = await visibleProducts(ctx);
        const hits = searchProducts(q, all.map((p) => ({ id: p.id, text: p.rawCaption, createdAt: p.createdAt })), { limit: 6, minScore: 0.3 });
        return hits.length ? replace('neworder', { ids: hits.map((h) => h.item.id) }) : stay(`No item matched “${cut(q, 30)}”.`);
      }
      if (!value.startsWith('p:')) return stay();
      const prod = await getProduct(ctx, value.slice(2));
      if (!prod) return stay('That item is gone.');
      const s = await getSettings(ctx);
      const price = renderProduct(prod, s, await getVendor(ctx, prod.vendorChatId)).price ?? (await askNumber(app, `What price per item? (${titleOf(prod)} has no price set)`, 1, 1_000_000_000));
      if (price === null) return stay('Cancelled.');
      const qty = await askNumber(app, 'How many?', 1, 99);
      if (qty === null) return stay('Cancelled.');
      const name = await askText(app, 'Customer’s name?', 60);
      if (name === null) return stay('Cancelled.');
      const phone = await askValue<string>(app, { prompt: 'Their phone number with country code (digits only, no leading 0, e.g. 2348031234567), or - to skip:', hint: 'Start with the country code, not 0 (e.g. 2348031234567), or send -', parse: (t) => (t.trim() === '-' ? '' : intlPhone(t)) });
      if (phone === null) return stay('Cancelled.');
      const address = await askText(app, 'Delivery address (or send "pickup"):', 200);
      if (address === null) return stay('Cancelled.');
      const pickup = /^pick ?up$/i.test(address.trim());
      const placed = await placeOrder(ctx, {
        customerId: phone || 'manual', customerName: name, phone: phone || null, chatId: phone ? `${phone}@s.whatsapp.net` : '',
        lines: [{ productId: prod.id, title: titleOf(prod), qty, unitPrice: price }], deliveryFee: pickup ? 0 : s.deliveryFee,
        address: pickup ? 'Pickup' : address, source: 'manual',
      });
      if (!placed.ok) return stay(placed.available > 0 ? `⚠️ Only ${placed.available} left in stock.` : '⚠️ That item is sold out.');
      app.notice = `✅ Order #${placed.order.number} created${placed.soldOut.length ? ` · ${placed.soldOut[0]} is now sold out` : ''}.`;
      return back();
    },
  },

  // ═══ shop tools ═══════════════════════════════════════════════════════════
  shop: {
    view: () => ({
      title: 'Shop tools',
      text: 'Stock counts, reports, and your broadcast list.',
      options: [
        { label: '📦 Stock', value: 'stock', description: 'How many you have; sells out by itself' },
        { label: '📊 Reports', value: 'reports', description: 'Today and this week' },
        { label: '📣 Broadcast list', value: 'broadcast', description: 'New arrivals to customers who opted in' },
      ],
    }),
    select: (value) => (value === 'stock' ? go('stock', { page: 0 }) : value === 'reports' ? go('reports') : value === 'broadcast' ? go('broadcast') : stay()),
  },

  stock: {
    async view({ ctx }, p: { page: number }) {
      const all = await visibleProducts(ctx);
      const pages = Math.max(1, Math.ceil(all.length / PAGE));
      const page = Math.min(Math.max(0, p.page), pages - 1);
      const options = all.slice(page * PAGE, page * PAGE + PAGE).map((x) => ({
        label: cut(titleOf(x), 32),
        value: `p:${x.id}`,
        description: `${x.stock === null || x.stock === undefined ? 'not tracked' : `${x.stock} in stock`}${x.status === 'soldout' ? ' · SOLD OUT' : ''}`,
      }));
      if (page > 0) options.push({ label: '⬅️ Previous page', value: `page:${page - 1}`, description: '' });
      if (page < pages - 1) options.push({ label: '➡️ Next page', value: `page:${page + 1}`, description: '' });
      return { title: 'Stock', text: all.length ? 'Pick an item to set how many you have. Tracked items sell out by themselves when the count reaches 0.' : 'No posted items yet.', options };
    },
    select(value, _app, p: { page: number }) {
      if (value.startsWith('page:')) return replace('stock', { page: Number(value.slice(5)) });
      return value.startsWith('p:') ? go('stockitem', { id: value.slice(2) }) : stay();
    },
  },

  stockitem: {
    async view({ ctx }, p: { id: string }) {
      const x = await getProduct(ctx, p.id);
      if (!x) return { title: 'Item', text: 'This item is gone.', options: [] };
      return {
        title: cut(titleOf(x), 30),
        text: `Stock: ${x.stock === null || x.stock === undefined ? 'not tracked' : x.stock}\nStatus: ${x.status === 'soldout' ? '⛔ sold out' : 'on sale'}`,
        options: [
          { label: '🔢 Set how many I have', value: 'set' },
          ...(x.stock !== null && x.stock !== undefined ? [{ label: '🚫 Stop tracking', value: 'off' }] : []),
          x.status === 'soldout' ? { label: '✅ Back on sale', value: 'on' } : { label: '⛔ Mark sold out', value: 'out' },
        ],
      };
    },
    async select(value, app, p: { id: string }) {
      const x = await getProduct(app.ctx, p.id);
      if (!x) return back();
      if (value === 'set') {
        const n = await askNumber(app, 'How many do you have? (0 to 9999)', 0, 9999);
        if (n === null) return stay('Cancelled.');
        await setStock(app.ctx, x.id, Math.round(n));
        return stay(n === 0 ? '⛔ Stock is 0: marked sold out.' : `✅ Stock set to ${Math.round(n)}.`);
      }
      if (value === 'off') { await setStock(app.ctx, x.id, null); return stay('🚫 No longer tracked.'); }
      if (value === 'out') { x.status = 'soldout'; x.stockSoldOut = false; await saveProduct(app.ctx, x); return stay('⛔ Marked sold out.'); }
      if (value === 'on') {
        if (x.stock === 0) return stay('⚠️ Stock is 0. Set how many you have first.');
        x.status = 'posted'; x.stockSoldOut = false; await saveProduct(app.ctx, x);
        return stay('✅ Back on sale.');
      }
      return stay();
    },
  },

  // ═══ reports ══════════════════════════════════════════════════════════════
  reports: {
    view: () => ({ title: 'Reports', text: 'A summary of what happened in your shop.', options: [{ label: '📅 Today', value: 'today' }, { label: '🗓️ Last 7 days', value: 'week' }] }),
    select: (value) => (value === 'today' || value === 'week' ? go('report', { kind: value }) : stay()),
  },
  report: {
    async view({ ctx }, p: { kind: ReportKind }) {
      const s = await getSettings(ctx);
      return { title: p.kind === 'today' ? 'Today' : 'Last 7 days', text: formatReport(await gatherReport(ctx, p.kind), { brand: s.brandName, symbol: s.currencySymbol }).split('\n').slice(1).join('\n') || 'Nothing to report yet.', options: [{ label: '🔄 Refresh', value: 'refresh' }] };
    },
    select: () => stay(),
  },

  // ═══ broadcast list ═══════════════════════════════════════════════════════
  broadcast: {
    async view({ ctx }) {
      const s = await getSettings(ctx);
      const [subs, prog] = await Promise.all([listSubscribers(ctx), broadcastProgress(ctx)]);
      return {
        title: 'Broadcast list',
        text: [
          `Broadcasts: ${s.broadcastEnabled ? '✅ ON (customers can reply “subscribe”)' : '⏸️ OFF'}`,
          `Subscribers: ${subs.length} · Limit: ${s.broadcastDailyCap} a day (new accounts start lower)`,
          prog.pending + prog.sent + prog.failed > 0 ? `Last broadcast: ${prog.sent} sent · ${prog.pending} waiting${prog.failed ? ` · ${prog.failed} failed` : ''}` : '',
          'Only people who asked to be on the list get messages, slowly, each with a STOP option.',
        ].filter(Boolean).join('\n'),
        options: [
          { label: `📣 Broadcasts: ${s.broadcastEnabled ? 'ON' : 'OFF'}`, value: 'toggle' },
          { label: `👥 Subscribers (${subs.length})`, value: 'subs' },
          { label: '🆕 Send new arrivals', value: 'digest', description: 'Items posted in the last 3 days' },
          { label: '✍️ Write a message', value: 'custom' },
          { label: '📊 Daily limit', value: 'cap' },
        ],
      };
    },
    async select(value, app) {
      const { ctx } = app;
      const s = await getSettings(ctx);
      if (value === 'toggle') { await updateSettings(ctx, { broadcastEnabled: !s.broadcastEnabled }); return stay(s.broadcastEnabled ? '⏸️ Broadcasts off. Queued messages wait.' : '📣 Broadcasts on. Customers can now reply “subscribe” to join.'); }
      if (value === 'subs') return go('subscribers', { page: 0 });
      if (value === 'cap') {
        const n = await askNumber(app, 'Most broadcast messages per day (1 to 300). Lower is safer.', 1, 300);
        if (n === null) return stay('Cancelled.');
        await updateSettings(ctx, { broadcastDailyCap: Math.round(n) });
        return stay(`✅ Daily limit: ${Math.round(n)}.`);
      }
      if (value === 'custom') {
        const t = await askText(app, 'Write your message (max 500 characters). “Reply STOP to unsubscribe” is added automatically.', 500);
        return t === null ? stay('Cancelled.') : go('bcpreview', { text: t });
      }
      if (value === 'digest') {
        const since = Date.now() - 3 * 86_400_000;
        const fresh = (await listProducts(ctx)).filter((p) => (p.status === 'posted' || p.status === 'queued') && (p.postedAt ?? p.createdAt) > since).slice(0, 6);
        if (!fresh.length) return stay('Nothing was posted in the last 3 days. Write a message instead.');
        const items = await Promise.all(fresh.map(async (p) => ({ title: titleOf(p), price: renderProduct(p, s, await getVendor(ctx, p.vendorChatId)).price })));
        return go('bcpreview', { text: buildDigest(items, s.brandName, s.currencySymbol) });
      }
      return stay();
    },
  },

  subscribers: {
    async view({ ctx }, p: { page: number }) {
      const all = await listSubscribers(ctx);
      const pages = Math.max(1, Math.ceil(all.length / PAGE));
      const page = Math.min(Math.max(0, p.page), pages - 1);
      const options = all.slice(page * PAGE, page * PAGE + PAGE).map((x) => ({ label: cut(x.name || x.phone || x.jid, 28), value: `s:${x.jid}`, description: `${x.phone ? `+${x.phone} · ` : ''}joined ${ago(x.at)}` }));
      if (page > 0) options.push({ label: '⬅️ Previous page', value: `page:${page - 1}`, description: '' });
      if (page < pages - 1) options.push({ label: '➡️ Next page', value: `page:${page + 1}`, description: '' });
      options.push({ label: '➕ Add a subscriber', value: 'add', description: 'Only someone who asked to join' });
      return { title: 'Subscribers', text: all.length ? `${all.length} on the list. Pick one to remove them.` : 'Nobody has subscribed yet. Customers join by replying “subscribe”.', options };
    },
    async select(value, app, p: { page: number }) {
      if (value.startsWith('page:')) return replace('subscribers', { page: Number(value.slice(5)) });
      if (value.startsWith('s:')) return go('subscriber', { jid: value.slice(2) });
      if (value === 'add') {
        const phone = await askValue<string>(app, { prompt: 'Their phone number with country code (digits only, no leading 0, e.g. 2348031234567). Only add people who asked to join:', hint: 'Start with the country code, not 0 (e.g. 2348031234567).', parse: intlPhone });
        if (phone === null) return stay('Cancelled.');
        const name = await askText(app, 'Their name (or - to skip):', 60);
        if (name === null) return stay('Cancelled.');
        const added = await addSubscriber(app.ctx, `${phone}@s.whatsapp.net`, name === '-' ? '' : name, phone);
        return stay(added ? '✅ Added.' : 'They are already on the list.');
      }
      return stay();
    },
  },
  subscriber: {
    view: ({ ctx }, p: { jid: string }) => ({ title: 'Subscriber', text: p.jid.split('@')[0], options: [{ label: '🗑️ Remove from the list', value: 'rm' }] }),
    async select(value, app, p: { jid: string }) {
      if (value !== 'rm') return stay();
      await removeSubscriber(app.ctx, p.jid);
      app.notice = '🗑️ Removed.';
      return back();
    },
  },
  bcpreview: {
    async view({ ctx }, p: { text: string }) {
      const [s, subs] = await Promise.all([getSettings(ctx), listSubscribers(ctx)]);
      const mins = Math.ceil((subs.length * ((config.broadcastGapMinSec + config.broadcastGapMaxSec) / 2)) / 60);
      return {
        title: 'Preview',
        text: `${p.text}\n_Reply *STOP* to unsubscribe._\n┄┄┄┄┄\nGoes to ${subs.length} subscriber${subs.length === 1 ? '' : 's'}, one every ${config.broadcastGapMinSec}-${config.broadcastGapMaxSec} seconds (about ${mins} min). ${s.broadcastEnabled ? '' : '⚠️ Broadcasts are OFF: turn them on first.'}`,
        options: subs.length && s.broadcastEnabled ? [{ label: `✅ Send to ${subs.length}`, value: 'send' }] : [],
      };
    },
    async select(value, app, p: { text: string }) {
      if (value !== 'send') return stay();
      const r = await createBroadcast(app.ctx, p.text);
      app.notice = `📣 Queued ${r.queued} message${r.queued === 1 ? '' : 's'}. They go out slowly; I’ll tell you when it’s done.`;
      return back();
    },
  },

  // ═══ price bands ══════════════════════════════════════════════════════════
  tiers: {
    async view({ ctx }) {
      const s = await getSettings(ctx);
      const sym = s.currencySymbol;
      return {
        title: 'Price bands',
        text: s.priceTiers.length
          ? `Your markup by vendor price:\n${describeTiers(s.priceTiers, sym).map((l) => `• ${l}`).join('\n')}\nThese replace your flat markup (${s.markupPercent}%). A vendor’s own markup still overrides them. A dearer item is never priced below a cheaper one, so just above a band’s top the price may stay level until the lower percentage catches up.`
          : `No price bands: every item gets your flat markup (${s.markupPercent}%).\nBands let you add a bigger % on cheap items and a smaller % on expensive ones, or a fixed profit per band (e.g. exactly ₦1,500 on items from ₦1,000 to ₦5,000).`,
        options: [
          { label: '✏️ Set my price bands', value: 'set', description: 'Type them in one message' },
          { label: '🧮 Try a price', value: 'try', description: 'See what an item would sell for' },
          ...(s.priceTiers.length ? [{ label: '🧹 Clear (use flat markup)', value: 'clear' }] : []),
        ],
      };
    },
    async select(value, app) {
      const { ctx } = app;
      const s = await getSettings(ctx);
      if (value === 'clear') { await updateSettings(ctx, { priceTiers: [] }); return stay('🧹 Cleared. Every item now gets the flat markup.'); }
      if (value === 'try') {
        const c = await askNumber(app, 'What does the vendor charge? (a number, e.g. 5000)', 1, 1_000_000_000);
        if (c === null) return stay('Cancelled.');
        const rules = rulesFor(s, null);
        const tier = rules.tiers.find((t) => t.upTo === null || c <= t.upTo);
        const price = resalePrice(c, rules);
        if (price > bandPrice(c, rules)) return stay(`🧮 ${formatMoney(c, s.currencySymbol)} from the vendor → you sell at ${formatMoney(price, s.currencySymbol)} (held level: the band just below sells at that price, and a dearer item is never priced under a cheaper one).`);
        return stay(`🧮 ${formatMoney(c, s.currencySymbol)} from the vendor → you sell at ${formatMoney(price, s.currencySymbol)} (${tier?.addAmount !== undefined ? `+${formatMoney(tier.addAmount, s.currencySymbol)} profit, not rounded` : `+${tier ? tier.markupPercent : rules.markupPercent}%${s.roundingStep ? `, rounded up to ${formatMoney(s.roundingStep, s.currencySymbol)}` : ''}`}).`);
      }
      if (value === 'set') {
        const t = await askText(app, 'Send your bands, one per line. A percentage:\n1000-7000 add 30 percent\n7100-12000 add 25 percent\nor an exact profit:\n1000-5000 add ₦1500\n5100-10000 add ₦2000\n20000 upward add 3000\n(You can mix both.)', 600);
        if (t === null) return stay('Cancelled.');
        const r = parseTierText(t);
        if (!r.ok) return stay(`❌ ${r.error}`);
        await updateSettings(ctx, { priceTiers: r.tiers });
        return stay(`✅ Saved ${r.tiers.length} price bands:\n${describeTiers(r.tiers, s.currencySymbol).map((l) => `• ${l}`).join('\n')}\n${r.notes.join(' ')}`);
      }
      return stay();
    },
  },
};
