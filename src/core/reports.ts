import { config } from '../config.js';
import { formatMoney } from '../lib/pricingEngine.js';
import { localParts } from '../lib/postingPolicy.js';
import { aiSentOn } from './aicare.js';
import { listProducts } from './catalog.js';
import { listLeads } from './leads.js';
import { listOrders } from './orders.js';
import { sentOn } from './queue.js';
import { getSettings } from './settings.js';
import { lowStock } from './stock.js';
import type { TenantContext } from './tenantContext.js';

export type ReportKind = 'today' | 'week';

const DAY = 86_400_000;
const dayOf = (ts: number) => localParts(ts, config.timeZone).day;

/** The local calendar days a report covers (today, or the last 7 days including today). */
export function daysFor(kind: ReportKind, now: number): string[] {
  const n = kind === 'today' ? 1 : 7;
  return Array.from({ length: n }, (_, i) => dayOf(now - i * DAY));
}

export interface ReportData {
  kind: ReportKind;
  posts: number;
  imported: number;
  /** Of those, how many a trusted vendor's auto-approve took without asking. */
  autoApproved: number;
  posted: number;
  aiReplies: number;
  newLeads: number;
  orders: { created: number; pending: number; paid: number; delivered: number; cancelled: number };
  revenue: number;
  top: Array<{ title: string; qty: number }>;
  open: { count: number; value: number };
  lowStock: Array<{ title: string; stock: number }>;
}

export async function gatherReport(ctx: TenantContext, kind: ReportKind, now = Date.now()): Promise<ReportData> {
  const days = new Set(daysFor(kind, now));
  const inRange = (ts: number | null | undefined) => ts != null && days.has(dayOf(ts));

  let posts = 0;
  let aiReplies = 0;
  for (const d of days) { posts += await sentOn(ctx, d); aiReplies += await aiSentOn(ctx, d); }

  const products = await listProducts(ctx);
  const orders = await listOrders(ctx);
  const created = orders.filter((o) => inRange(o.createdAt));
  const count = (st: string) => created.filter((o) => o.status === st).length;

  const byTitle = new Map<string, number>();
  for (const o of created.filter((x) => x.status !== 'cancelled')) for (const l of o.lines) byTitle.set(l.title, (byTitle.get(l.title) ?? 0) + l.qty);

  const open = orders.filter((o) => o.status === 'pending' || o.status === 'paid');
  return {
    kind,
    posts,
    imported: products.filter((p) => inRange(p.createdAt)).length,
    autoApproved: products.filter((p) => p.autoApproved && inRange(p.createdAt)).length,
    posted: products.filter((p) => inRange(p.postedAt)).length,
    aiReplies,
    newLeads: (await listLeads(ctx)).filter((l) => inRange(l.at)).length,
    orders: { created: created.length, pending: count('pending'), paid: count('paid'), delivered: count('delivered'), cancelled: count('cancelled') },
    revenue: orders.filter((o) => (o.status === 'paid' || o.status === 'delivered') && inRange(o.paidAt)).reduce((n, o) => n + o.total, 0),
    top: [...byTitle.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([title, qty]) => ({ title, qty })),
    open: { count: open.length, value: open.reduce((n, o) => n + o.total, 0) },
    lowStock: (await lowStock(ctx)).slice(0, 5).map((x) => ({ title: x.title, stock: x.stock })),
  };
}

export const isQuietReport = (d: ReportData): boolean =>
  d.posts + d.imported + d.posted + d.aiReplies + d.newLeads + d.orders.created === 0 && d.revenue === 0 && d.open.count === 0;

export function formatReport(d: ReportData, o: { brand: string; symbol: string }): string {
  const money = (n: number) => formatMoney(n, o.symbol);
  const lines = [`📊 *${d.kind === 'today' ? 'Today' : 'Last 7 days'}*${o.brand ? ` · ${o.brand}` : ''}`];
  if (d.imported + d.posted + d.posts > 0) lines.push(`📥 ${d.imported} new item${d.imported === 1 ? '' : 's'} from vendors${d.autoApproved ? ` (${d.autoApproved} auto-approved)` : ''} · ✅ ${d.posted} posted · 📤 ${d.posts} post${d.posts === 1 ? '' : 's'} sent`);
  if (d.aiReplies + d.newLeads > 0) lines.push(`🤖 ${d.aiReplies} assistant repl${d.aiReplies === 1 ? 'y' : 'ies'} · 🙋 ${d.newLeads} new lead${d.newLeads === 1 ? '' : 's'}`);
  if (d.orders.created > 0) {
    const bits = [d.orders.paid && `${d.orders.paid} paid`, d.orders.delivered && `${d.orders.delivered} delivered`, d.orders.pending && `${d.orders.pending} pending`, d.orders.cancelled && `${d.orders.cancelled} cancelled`].filter(Boolean).join(', ');
    lines.push(`🧾 ${d.orders.created} new order${d.orders.created === 1 ? '' : 's'}${bits ? ` (${bits})` : ''}`);
  }
  if (d.revenue > 0) lines.push(`💰 Money in: *${money(d.revenue)}*`);
  if (d.top.length) lines.push(`🔥 Best sellers: ${d.top.map((t) => `${t.title} ×${t.qty}`).join(', ')}`);
  if (d.open.count > 0) lines.push(`⏳ Open orders: ${d.open.count} (${money(d.open.value)})`);
  if (d.lowStock.length) lines.push(`📦 Low stock: ${d.lowStock.map((x) => `${x.title} (${x.stock})`).join(', ')}`);
  if (lines.length === 1) lines.push('Nothing to report yet.');
  return lines.join('\n');
}

/** The evening summary: once a day, after the chosen hour, only when there is something to say. */
export async function maybeSendSummary(ctx: TenantContext, now = Date.now()): Promise<boolean> {
  const s = await getSettings(ctx);
  if (!s.summaryEnabled || !ctx.online) return false;
  const { day, hour } = localParts(now, config.timeZone);
  if (hour < s.summaryHour) return false;
  const meta = ctx.store('report_meta');
  if ((await meta.get('lastDay')) === day) return false;
  await meta.set('lastDay', day); // marked first: a failed send must not repeat every ten minutes

  const data = await gatherReport(ctx, 'today', now);
  if (isQuietReport(data)) return false;
  await ctx.getSock().sendMessage(`${ctx.tenant.number}@s.whatsapp.net`, { text: formatReport(data, { brand: s.brandName, symbol: s.currencySymbol }) });
  return true;
}
