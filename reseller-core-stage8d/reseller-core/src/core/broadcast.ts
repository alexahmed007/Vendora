import { config } from '../config.js';
import { canSendNow, localParts, nextGapMs } from '../lib/postingPolicy.js';
import { formatMoney } from '../lib/pricingEngine.js';
import { getMeta, patchMeta } from './queue.js';
import { notifyOwner } from './publisher.js';
import { classifySendError } from './sender.js';
import { getSettings } from './settings.js';
import type { TenantContext } from './tenantContext.js';

/**
 * "New arrivals" messages to customers who OPTED IN. Slow, capped, never to anyone who hasn't asked, and every
 * message ends with how to stop. Opting out is always honoured, even when broadcasts are switched off.
 */

export interface Subscriber { jid: string; name: string; phone: string | null; at: number }

export interface BroadcastJob {
  id: string;
  broadcastId: string;
  jid: string;
  name: string;
  /** The message without the unsubscribe line (added when sending). */
  text: string;
  state: 'pending' | 'sending' | 'done' | 'failed' | 'skipped';
  attempts: number;
  notBefore: number;
  createdAt: number;
  finishedAt?: number;
  error?: string | null;
}

export const UNSUBSCRIBE_LINE = '\n\n_Reply *STOP* to unsubscribe._';

const subs = (ctx: TenantContext) => ctx.store('subscribers');
const jobs = (ctx: TenantContext) => ctx.store('bcast_jobs');
const bmeta = (ctx: TenantContext) => ctx.store('bcast_meta');
const bstats = (ctx: TenantContext) => ctx.store('bcast_stats');

export const isSubscribeRequest = (t: string) =>
  /\b(subscribe|join (the |your |our )?(list|updates|broadcast|channel)|send me (the )?(updates|new arrivals|your new)|notify me (of|about|when)|add me to (the |your )?(list|updates|broadcast))\b/i.test(t) && !/\bunsubscribe\b/i.test(t);
export const isUnsubscribe = (t: string) => /^(stop|unsubscribe|opt ?out|stop (sending|messages?|updates?)|remove me)[\s.!]*$/i.test(t.trim());

export async function addSubscriber(ctx: TenantContext, jid: string, name: string, phone: string | null, now = Date.now()): Promise<boolean> {
  if (await subs(ctx).has(jid)) return false;
  await subs(ctx).set(jid, { jid, name, phone, at: now } satisfies Subscriber);
  return true;
}
export async function removeSubscriber(ctx: TenantContext, jid: string): Promise<boolean> {
  const had = await subs(ctx).has(jid);
  await subs(ctx).del(jid);
  return had;
}
export const isSubscribed = (ctx: TenantContext, jid: string) => subs(ctx).has(jid);
export async function listSubscribers(ctx: TenantContext): Promise<Subscriber[]> {
  return (Object.values(await subs(ctx).getAll()) as Subscriber[]).sort((a, b) => b.at - a.at);
}

/** A short "new arrivals" message from item titles and prices. */
export function buildDigest(items: Array<{ title: string; price: number | null }>, brand: string, symbol: string): string {
  const lines = items.slice(0, 6).map((i) => `• ${i.title}${i.price !== null ? ` — ${formatMoney(i.price, symbol)}` : ''}`);
  return [`🛍️ *New at ${brand || 'our shop'}*`, ...lines, '', 'Reply with the item name to order.'].join('\n');
}

/** Queue a message to every current subscriber. */
export async function createBroadcast(ctx: TenantContext, text: string, now = Date.now()): Promise<{ id: string; queued: number }> {
  const id = `b${now.toString(36)}`;
  const all = await listSubscribers(ctx);
  let n = 0;
  for (const s of all) {
    const job: BroadcastJob = { id: `${id}-${n++}`, broadcastId: id, jid: s.jid, name: s.name, text, state: 'pending', attempts: 0, notBefore: now, createdAt: now + n };
    await jobs(ctx).set(job.id, job);
  }
  return { id, queued: all.length };
}

export async function listBroadcastJobs(ctx: TenantContext): Promise<BroadcastJob[]> {
  return (Object.values(await jobs(ctx).getAll()) as BroadcastJob[]).sort((a, b) => a.createdAt - b.createdAt);
}

export async function broadcastProgress(ctx: TenantContext): Promise<{ pending: number; sent: number; failed: number }> {
  const all = await listBroadcastJobs(ctx);
  return { pending: all.filter((j) => j.state === 'pending' || j.state === 'sending').length, sent: all.filter((j) => j.state === 'done').length, failed: all.filter((j) => j.state === 'failed').length };
}

export async function pruneBroadcasts(ctx: TenantContext, now = Date.now()): Promise<number> {
  let n = 0;
  for (const j of await listBroadcastJobs(ctx)) if (j.state !== 'pending' && j.state !== 'sending' && now - (j.finishedAt ?? j.createdAt) > 7 * 86_400_000) { await jobs(ctx).del(j.id); n++; }
  return n;
}

export type BroadcastResult = { kind: 'idle' } | { kind: 'blocked'; reason: string } | { kind: 'sent' | 'skipped' | 'retry' | 'failed'; jobId: string };

export interface BroadcastDeps { now?: () => number; rand?: () => number; notify?: (ctx: TenantContext, key: string, text: string) => Promise<void> }

/** Send at most one queued message, if the rules allow it right now. Called every few seconds. */
export async function broadcastTick(ctx: TenantContext, deps: BroadcastDeps = {}): Promise<BroadcastResult> {
  const now = (deps.now ?? Date.now)();
  const notify = deps.notify ?? notifyOwner;
  if (!ctx.online) return { kind: 'blocked', reason: 'offline' };

  const due = (await listBroadcastJobs(ctx)).filter((j) => j.state === 'pending' && j.notBefore <= now);
  if (due.length === 0) return { kind: 'idle' };

  const s = await getSettings(ctx);
  const post = await getMeta(ctx); // the rate-limit pause is shared with posting
  const meta = ((await bmeta(ctx).get('main')) as { nextSendAt?: number } | null) ?? {};
  const { day } = localParts(now, config.timeZone);
  const verdict = canSendNow({
    enabled: s.postingEnabled && s.broadcastEnabled, now, timeZone: config.timeZone, createdAt: ctx.tenant.createdAt,
    sentToday: (((await bstats(ctx).get(`day:${day}`)) as { n: number } | null)?.n) ?? 0, dailyCap: s.broadcastDailyCap,
    quietStart: s.quietStart, quietEnd: s.quietEnd, nextSendAt: meta.nextSendAt ?? 0, pausedUntil: post.pausedUntil,
  });
  if (!verdict.ok) return { kind: 'blocked', reason: verdict.reason };

  const job = due[0];
  const gap = () => nextGapMs(config.broadcastGapMinSec, config.broadcastGapMaxSec, deps.rand);
  if (!(await isSubscribed(ctx, job.jid))) {
    await jobs(ctx).set(job.id, { ...job, state: 'skipped', finishedAt: now, error: 'unsubscribed meanwhile' });
    await finishedCheck(ctx, job.broadcastId, notify); // the skipped job may have been the last one
    return { kind: 'skipped', jobId: job.id };
  }

  await jobs(ctx).set(job.id, { ...job, state: 'sending', attempts: job.attempts + 1 });
  try {
    await ctx.getSock().sendMessage(job.jid, { text: job.text + UNSUBSCRIBE_LINE });
    await jobs(ctx).set(job.id, { ...job, state: 'done', attempts: job.attempts + 1, finishedAt: now, error: null });
    await bstats(ctx).mutate(`day:${day}`, (c: { n: number } | null) => ({ n: (c?.n ?? 0) + 1 }));
    await bmeta(ctx).set('main', { nextSendAt: now + gap() });
    await finishedCheck(ctx, job.broadcastId, notify);
    return { kind: 'sent', jobId: job.id };
  } catch (err) {
    const e = classifySendError(err);
    let state: BroadcastJob['state'] = 'failed';
    let notBefore = job.notBefore;
    if (e.kind === 'ratelimit') {
      state = 'pending'; notBefore = now + 30 * 60_000;
      await patchMeta(ctx, { pausedUntil: now + 2 * 3_600_000 });
      await notify(ctx, 'ratelimit', '🛑 WhatsApp is slowing your account down (rate limit). Broadcasts and posting are paused for 2 hours to protect your number.');
    } else if (e.kind === 'transient' && job.attempts + 1 < 3) {
      state = 'pending'; notBefore = now + (job.attempts === 0 ? 5 : 20) * 60_000;
    }
    await jobs(ctx).set(job.id, { ...job, state, attempts: job.attempts + 1, notBefore, error: e.message, ...(state === 'failed' ? { finishedAt: now } : {}) });
    await bmeta(ctx).set('main', { nextSendAt: now + gap() });
    if (state === 'failed') await finishedCheck(ctx, job.broadcastId, notify);
    return { kind: state === 'pending' ? 'retry' : 'failed', jobId: job.id };
  }
}

/**
 * Jobs left "sending" by a crash or restart. We can't know whether the message reached the customer,
 * and a duplicate looks worse than a miss, so (like posts) they're marked failed, never re-sent. Without this
 * the broadcast would stay "in progress" forever and its "finished" summary would never arrive.
 */
export async function recoverStaleBroadcasts(ctx: TenantContext, now = Date.now(), deps: BroadcastDeps = {}): Promise<number> {
  const notify = deps.notify ?? notifyOwner;
  const touched = new Set<string>();
  let n = 0;
  for (const j of await listBroadcastJobs(ctx)) {
    if (j.state !== 'sending') continue;
    await jobs(ctx).set(j.id, { ...j, state: 'failed', error: 'Interrupted by a restart while sending. It may or may not have been delivered.', finishedAt: now });
    touched.add(j.broadcastId);
    n++;
  }
  // If that was the last unfinished work of a broadcast, close it out (only when we can actually tell the owner).
  if (ctx.online) for (const id of touched) await finishedCheck(ctx, id, notify);
  return n;
}

async function finishedCheck(ctx: TenantContext, broadcastId: string, notify: NonNullable<BroadcastDeps['notify']>): Promise<void> {
  const mine = (await listBroadcastJobs(ctx)).filter((j) => j.broadcastId === broadcastId);
  if (mine.some((j) => j.state === 'pending' || j.state === 'sending')) return;
  const sent = mine.filter((j) => j.state === 'done').length;
  await notify(ctx, `bcast-done:${broadcastId}`, `📣 Broadcast finished: ${sent} sent${mine.length - sent ? `, ${mine.length - sent} not delivered` : ''}.`);
}
