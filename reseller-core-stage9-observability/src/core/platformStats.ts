import { gatherReport } from './reports.js';
import { logLine } from './log.js';
import type { SessionManager } from './sessionManager.js';
import { TenantContext } from './tenantContext.js';
import { listTenants, planEnded, type TenantRecord } from '../store/tenants.js';
import { isControlTenant } from './billing.js';

export interface CustomerStat {
  id: string; label: string; status: string; running: boolean;
  postsToday: number; postsWeek: number; aiRepliesWeek: number; ordersWeek: number; leadsWeek: number;
}

export interface PlatformStats {
  customers: number;
  running: number;
  postsToday: number; postsWeek: number; aiRepliesWeek: number; ordersWeek: number; leadsWeek: number;
  /** Busiest first. */
  perCustomer: CustomerStat[];
  /** Running with a live plan, yet nothing at all happened in 7 days: worth a call. */
  quiet: CustomerStat[];
}

/**
 * How the platform as a whole is being used. Counts only: the admin sees how busy each customer is,
 * never their products, orders, buyers or messages.
 */
export async function gatherPlatformStats(sessions: Pick<SessionManager, 'list'>, now = Date.now()): Promise<PlatformStats> {
  const live = new Map(sessions.list().map((c) => [c.id, c]));
  const tenants = (await listTenants()).filter((t: TenantRecord) => !isControlTenant(t) && (t.status === 'active' || t.status === 'needs_relink'));
  const per: CustomerStat[] = [];
  for (const t of tenants) {
    try {
      const ctx = live.get(t.id) ?? new TenantContext(t);          // a stopped customer's data is read just the same
      const [today, week] = [await gatherReport(ctx, 'today', now), await gatherReport(ctx, 'week', now)];
      per.push({ id: t.id, label: t.label || t.id, status: t.status, running: live.has(t.id), postsToday: today.posts, postsWeek: week.posts, aiRepliesWeek: week.aiReplies, ordersWeek: week.orders.created, leadsWeek: week.newLeads });
    } catch (err) {
      logLine('error', 'stats', `${t.id}: ${(err as Error).message}`, { tenant: t.id, error: (err as Error).message });       // one unreadable customer must not blank the screen
    }
  }
  const sum = (f: (c: CustomerStat) => number) => per.reduce((n, c) => n + f(c), 0);
  const busy = (c: CustomerStat) => c.postsWeek + c.aiRepliesWeek + c.ordersWeek + c.leadsWeek;
  const byId = new Map(tenants.map((t) => [t.id, t]));
  return {
    customers: tenants.length,
    running: per.filter((c) => c.running).length,
    postsToday: sum((c) => c.postsToday), postsWeek: sum((c) => c.postsWeek), aiRepliesWeek: sum((c) => c.aiRepliesWeek), ordersWeek: sum((c) => c.ordersWeek), leadsWeek: sum((c) => c.leadsWeek),
    perCustomer: [...per].sort((a, b) => busy(b) - busy(a) || a.id.localeCompare(b.id)),
    quiet: per.filter((c) => c.running && busy(c) === 0 && !planEnded(byId.get(c.id)!, now)),
  };
}

export function formatPlatformStats(s: PlatformStats): string {
  const n = (x: number, one: string, many = `${one}s`) => `${x} ${x === 1 ? one : many}`;
  const lines = [
    `${n(s.customers, 'live customer')} · ${s.running} running now`,
    `Today: ${n(s.postsToday, 'post')} sent`,
    `Last 7 days: ${n(s.postsWeek, 'post')} · ${n(s.aiRepliesWeek, 'assistant reply', 'assistant replies')} · ${n(s.leadsWeek, 'lead')} · ${n(s.ordersWeek, 'order')}`,
  ];
  if (s.perCustomer.length) lines.push('', ...s.perCustomer.slice(0, 8).map((c) => `• ${c.label}: ${c.postsWeek} posts, ${c.aiRepliesWeek} replies, ${c.ordersWeek} orders${c.running ? '' : ' (not running)'}`));
  if (s.quiet.length) lines.push('', `😴 Quiet all week: ${s.quiet.map((c) => c.label).join(', ')}`);
  return lines.join('\n');
}
