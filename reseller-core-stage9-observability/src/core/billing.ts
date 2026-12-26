import { config } from '../config.js';
import { formatMoney } from '../lib/pricingEngine.js';
import { createStore } from '../store/pluginStore.js';
import { listTenants, patchTenant, planEnded, type TenantRecord } from '../store/tenants.js';
import type { SessionManager } from './sessionManager.js';

export const DAY = 86_400_000;
const payments = createStore('core').table!('payments');

/** A payment the admin received from one customer, and the days it bought. */
export interface Payment { id: string; tenantId: string; at: number; amount: number; days: number; note: string }

export const isControlTenant = (t: Pick<TenantRecord, 'number'>): boolean => config.adminNumber !== '' && t.number === config.adminNumber;
export const money = (n: number): string => formatMoney(n, config.platformCurrency);
export const fmtDate = (ts: number): string => new Intl.DateTimeFormat('en-GB', { timeZone: config.timeZone, dateStyle: 'medium' }).format(new Date(ts));

export interface Extension { expiresAt: number; wasExpired: boolean; started: boolean }

/**
 * Add `days` to a customer's plan. An active plan keeps its end date and adds on top; a plan that
 * has already run out restarts from NOW (no back-dating: the lapsed days are not billed).
 * A customer whose plan had expired is switched back on and their session starts straight away.
 */
export async function extendPlan(sessions: Pick<SessionManager, 'list' | 'start'>, t: TenantRecord, days: number, now = Date.now(), plan?: string): Promise<Extension> {
  const base = t.expiresAt && t.expiresAt > now ? t.expiresAt : now;
  const expiresAt = base + days * DAY;
  const wasExpired = t.status === 'expired';
  await patchTenant(t.id, { expiresAt, ...(plan ? { plan } : {}), ...(wasExpired ? { status: 'active' as const } : {}) });
  const live = sessions.list().find((c) => c.id === t.id);
  if (live) { live.tenant.expiresAt = expiresAt; if (plan) live.tenant.plan = plan; }   // a running session learns the new date at once
  let started = false;
  if (wasExpired) started = Boolean(await sessions.start({ ...t, expiresAt, ...(plan ? { plan } : {}), status: 'active' }));
  return { expiresAt, wasExpired, started };
}

/** Record money received and extend the plan by what it bought. The first payment turns a trial into a monthly plan. */
export async function recordPayment(
  sessions: Pick<SessionManager, 'list' | 'start'>,
  t: TenantRecord,
  input: { amount: number; days: number; note?: string },
  now = Date.now(),
): Promise<{ payment: Payment } & Extension> {
  if (!(input.amount > 0 && input.amount <= 1_000_000_000)) throw new Error('the amount must be more than 0 and at most 1,000,000,000');
  if (!Number.isInteger(input.days) || input.days < 1 || input.days > 3650) throw new Error('days must be a whole number from 1 to 3650');
  const payment: Payment = {
    id: `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    tenantId: t.id,
    at: now,
    amount: Math.round(input.amount * 100) / 100,
    days: input.days,
    note: (input.note ?? '').trim().slice(0, 120),
  };
  await payments.set(payment.id, payment);          // the money first: if extending then fails, the record of it is not lost
  const ext = await extendPlan(sessions, t, input.days, now, t.plan === 'admin' ? undefined : 'monthly');
  return { payment, ...ext };
}

/** Newest first. */
export async function listPayments(tenantId?: string): Promise<Payment[]> {
  const all = Object.values(await payments.getAll()) as Payment[];
  return all.filter((p) => !tenantId || p.tenantId === tenantId).sort((a, b) => b.at - a.at);
}

export interface BillingOverview {
  customers: number;
  noExpiry: number;
  /** Plans ending within 7 days (paused customers left out), soonest first. */
  endingSoon: TenantRecord[];
  /** Plans that have ended, most recent first. */
  lapsed: TenantRecord[];
  paid30: number;
  payments30: number;
}

export async function billingOverview(now = Date.now()): Promise<BillingOverview> {
  const all = (await listTenants()).filter((t) => !isControlTenant(t));
  const recent = (await listPayments()).filter((p) => p.at >= now - 30 * DAY);
  return {
    customers: all.length,
    noExpiry: all.filter((t) => t.expiresAt === null).length,
    endingSoon: all.filter((t) => t.expiresAt !== null && t.expiresAt > now && t.expiresAt - now <= 7 * DAY && t.status !== 'paused').sort((a, b) => a.expiresAt! - b.expiresAt!),
    lapsed: all.filter((t) => planEnded(t, now)).sort((a, b) => b.expiresAt! - a.expiresAt!),
    paid30: recent.reduce((n, p) => n + p.amount, 0),
    payments30: recent.length,
  };
}

/** "3 days left" / "ended 2 days ago" / "no expiry". */
export function timeLeft(t: Pick<TenantRecord, 'expiresAt'>, now = Date.now()): string {
  if (t.expiresAt === null) return 'no expiry';
  const days = Math.floor(Math.abs(t.expiresAt - now) / DAY);
  if (t.expiresAt <= now) return days === 0 ? 'ended today' : `ended ${days} day${days === 1 ? '' : 's'} ago`;
  return days === 0 ? 'ends today' : `${days} day${days === 1 ? '' : 's'} left`;
}
