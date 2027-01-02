import { config } from '../config.js';
import { logLine } from './log.js';
import { count } from './metrics.js';
import { canSendNow, dailyLimit, localParts, nextGapMs } from '../lib/postingPolicy.js';
import { platformEvents } from './alerts.js';
import { buildStatusAudience } from './audience.js';
import { logoBuffer } from './branding.js';
import { getProduct, listProducts, saveProduct } from './catalog.js';
import {
  addJobs, countSent, getMeta, jobsForProduct, listJobs, patchMeta, recordSent, saveJob, sentOn,
  type JobTarget, type PostJob,
} from './queue.js';
import { deleteStoredMedia, loadStoredMedia } from './mediaStore.js';
import { renderProduct } from './render.js';
import { classifySendError, type Sender } from './sender.js';
import { getSettings } from './settings.js';
import { getTarget, listTargets } from './targets.js';
import type { TenantContext } from './tenantContext.js';
import { getVendor } from './vendors.js';

export interface PublishDeps {
  sender: Sender;
  now?: () => number;
  rand?: () => number;
  /** Tell the owner something. Default: a private message in their own chat, at most once an hour per topic. */
  notify?: (ctx: TenantContext, key: string, text: string) => Promise<void>;
}

export type RunResult =
  | { kind: 'idle' }
  | { kind: 'blocked'; reason: string }
  | { kind: 'sent'; jobId: string }
  | { kind: 'skipped'; jobId: string; why: string }
  | { kind: 'retry'; jobId: string; error: string }
  | { kind: 'failed'; jobId: string; error: string };

const RETRY_DELAYS_MS = [2 * 60_000, 10 * 60_000, 30 * 60_000];
const lastNotice = new WeakMap<TenantContext, Map<string, number>>();

export async function notifyOwner(ctx: TenantContext, key: string, text: string): Promise<void> {
  let seen = lastNotice.get(ctx);
  if (!seen) lastNotice.set(ctx, (seen = new Map()));
  const last = seen.get(key);
  if (last && Date.now() - last < 3_600_000) return;
  seen.set(key, Date.now());
  await ctx.trySock()?.sendMessage(`${ctx.tenant.number}@s.whatsapp.net`, { text })?.catch(() => undefined);
}

const nameOf = (p: { rawCaption: string }) => (p.rawCaption.split('\n')[0] || 'an item').slice(0, 40);

// ── queueing ────────────────────────────────────────────────────────────────

/** Queue an approved item for every place the reseller posts to. */
export async function enqueueProduct(ctx: TenantContext, productId: string, opts: { notBefore?: number } = {}): Promise<{ queued: number; reason?: 'no-targets' | 'already-queued' | 'missing' }> {
  const product = await getProduct(ctx, productId);
  if (!product) return { queued: 0, reason: 'missing' };
  if ((await jobsForProduct(ctx, productId)).some((j) => j.state === 'pending' || j.state === 'sending')) return { queued: 0, reason: 'already-queued' };

  const settings = await getSettings(ctx);
  const targets: JobTarget[] = (await listTargets(ctx)).filter((t) => t.enabled).map((t) => ({ type: 'group', jid: t.chatId, name: t.name }));
  if (settings.postToStatus) targets.push({ type: 'status' });
  if (targets.length === 0) return { queued: 0, reason: 'no-targets' };

  const now = Date.now();
  await addJobs(ctx, productId, targets, now, Math.max(now, opts.notBefore ?? 0));   // a chosen hour only delays the start: the usual limits, gaps and quiet hours still apply
  product.status = 'queued';
  product.postError = null;
  await saveProduct(ctx, product);
  return { queued: targets.length };
}

/** Queue every approved item that isn't queued yet. Returns how many items were queued. */
export async function enqueueApproved(ctx: TenantContext): Promise<{ items: number; reason?: 'no-targets' }> {
  let items = 0;
  for (const p of await listProducts(ctx, { status: 'approved' })) {
    const r = await enqueueProduct(ctx, p.id);
    if (r.reason === 'no-targets') return { items, reason: 'no-targets' };
    if (r.queued > 0) items++;
  }
  return { items };
}

/** Recompute an item's status from its jobs. */
export async function refreshProductStatus(ctx: TenantContext, productId: string): Promise<void> {
  const p = await getProduct(ctx, productId);
  if (!p || p.status === 'ignored' || p.status === 'soldout') return;
  const jobs = await jobsForProduct(ctx, productId);
  if (jobs.length === 0) return;

  // A job taken out of the queue after an error keeps its reason here for the owner.
  const problem = jobs.find((j) => j.state === 'failed') ?? jobs.find((j) => j.state === 'skipped' && j.error);
  if (jobs.some((j) => j.state === 'pending' || j.state === 'sending')) {
    p.status = 'queued';
  } else if (jobs.some((j) => j.state === 'done')) {
    p.status = 'posted';
    p.postedAt = p.postedAt ?? Date.now();
    p.postError = problem?.error ?? null; // partly posted: keep the reason visible
  } else {
    p.status = 'approved'; // nothing went out; the owner can approve it again
    p.postError = problem?.error ?? 'Nothing was sent.';
  }
  await saveProduct(ctx, p);
  // Every target is finished and at least one went out: the saved photos are no longer needed.
  if (p.status === 'posted') await deleteStoredMedia(ctx, productId);
}

// ── sending ─────────────────────────────────────────────────────────────────

/**
 * Send at most one due job, if the posting rules allow it right now. Called every few seconds.
 * One job at a time per tenant, with a random human-like gap after each, a daily ceiling that
 * ramps up for new accounts, quiet hours, and automatic pauses when WhatsApp pushes back.
 */
export async function runOnce(ctx: TenantContext, deps: PublishDeps): Promise<RunResult> {
  const now = (deps.now ?? Date.now)();
  const rand = deps.rand ?? Math.random;
  const notify = deps.notify ?? notifyOwner;

  if (!ctx.online) return { kind: 'blocked', reason: 'offline' };
  const due = (await listJobs(ctx, 'pending')).filter((j) => j.notBefore <= now);
  if (due.length === 0) return { kind: 'idle' };

  const settings = await getSettings(ctx);
  const meta = await getMeta(ctx);
  const { day } = localParts(now, config.timeZone);
  const verdict = canSendNow({
    enabled: settings.postingEnabled,
    now,
    timeZone: config.timeZone,
    createdAt: ctx.tenant.createdAt,
    sentToday: await sentOn(ctx, day),
    dailyCap: settings.dailyCap,
    quietStart: settings.quietStart,
    quietEnd: settings.quietEnd,
    nextSendAt: meta.nextSendAt,
    pausedUntil: meta.pausedUntil,
  });
  if (!verdict.ok) return { kind: 'blocked', reason: verdict.reason };

  const job = due[0];
  const skip = async (why: string): Promise<RunResult> => {
    job.state = 'skipped';
    job.error = why;
    job.finishedAt = now;
    await saveJob(ctx, job);
    await refreshProductStatus(ctx, job.productId);
    return { kind: 'skipped', jobId: job.id, why };
  };

  const product = await getProduct(ctx, job.productId);
  if (!product) return skip('the item was removed');
  if (product.status === 'ignored' || product.status === 'soldout') return skip(`the item is ${product.status}`);
  if (job.target.type === 'group') {
    const t = await getTarget(ctx, job.target.jid);
    if (!t || !t.enabled) return skip('that group is no longer a posting target');
  }

  const caption = renderProduct(product, settings, await getVendor(ctx, product.vendorChatId)).caption;
  // The reseller's logo goes on photos only, and only when the watermark is switched on and a logo is saved.
  const logo = settings.watermarkEnabled && product.media.some((m) => m.type === 'image') ? await logoBuffer(ctx).catch(() => null) : null;
  const stored = await loadStoredMedia(ctx, product.id, product.media.length);
  const payload = { media: product.media, stored, caption, ...(logo ? { watermark: { logo } } : {}) };
  const toJid = job.target.type === 'group' ? job.target.jid : 'status@broadcast';
  job.state = 'sending';
  job.attempts++;
  job.startedAt = now;
  await saveJob(ctx, job); // saved BEFORE sending: a crash mid-send is detected on restart instead of silently re-sent

  try {
    const ids =
      job.target.type === 'group'
        ? await deps.sender.sendGroup(ctx, job.target.jid, payload)
        : await deps.sender.sendStatus(ctx, await buildStatusAudience(ctx), payload);

    job.state = 'done';
    job.finishedAt = now;
    job.sentIds = ids;
    job.error = null;
    await saveJob(ctx, job);
    await recordSent(ctx, product.id, toJid, ids);
    await countSent(ctx, day);
    await patchMeta(ctx, { nextSendAt: now + nextGapMs(settings.gapMinSec, settings.gapMaxSec, rand), consecutiveFailures: 0, lastSentAt: now });
    await refreshProductStatus(ctx, product.id);
    count('posts_sent');
    logLine('info', 'post.sent', `posted job ${job.id}`, { tenant: ctx.id, jobId: job.id, productId: product.id, target: job.target.type });
    return { kind: 'sent', jobId: job.id };
  } catch (err) {
    const e = classifySendError(err);
    const partial = (err as { partialIds?: string[] }).partialIds ?? (e as { partialIds?: string[] }).partialIds ?? [];
    if (partial.length) await recordSent(ctx, product.id, toJid, partial);

    const where = job.target.type === 'group' ? `“${job.target.name}”` : 'your status';
    // A job that cannot go out leaves the queue ("skipped"): a dead photo link, a refused group, or
    // a temporary error after 3 tries. Only "pending" stays in the queue to try again.
    let state: 'pending' | 'skipped' = 'skipped';
    let consecutive = meta.consecutiveFailures;
    let pausedUntil = meta.pausedUntil;

    if (e.kind === 'ratelimit') {
      state = 'pending';
      job.notBefore = now + 30 * 60_000;
      consecutive++;
      pausedUntil = now + 2 * 3_600_000;
      platformEvents.emit('ratelimit', ctx.id);
      await notify(ctx, 'ratelimit', `🛑 WhatsApp is slowing your account down (rate limit). I've paused posting for 2 hours to protect your number. Consider lowering your daily limit in .menu → Posting → Limits.`);
    } else if (e.kind === 'transient') {
      consecutive++;
      if (job.attempts < RETRY_DELAYS_MS.length) {
        state = 'pending';
        job.notBefore = now + RETRY_DELAYS_MS[job.attempts - 1];
      } else {
        // Out of tries: take it out of the queue instead of leaving a dead job behind.
        await notify(ctx, `retired:${e.message}`, `⚠️ Couldn't post ${nameOf(product)} to ${where} after ${job.attempts} tries (${e.message}). I removed it from the queue.`);
      }
      if (consecutive >= 3) {
        pausedUntil = now + 60 * 60_000;
        await notify(ctx, 'failures', `⚠️ Posting failed 3 times in a row (${e.message}). I've paused posting for an hour. Check your connection, then .menu → Posting.`);
      }
    } else {
      // Permanent: the photo/video is gone from WhatsApp, the group refused the post, or the media is
      // too large. Retrying cannot help, so the job leaves the queue at once.
      await notify(ctx, `perm:${e.message}`, `⚠️ Couldn't post ${nameOf(product)} to ${where}: ${e.message}. I removed it from the queue.`);
    }

    job.state = state;
    job.error = e.message;
    if (state === 'skipped') job.finishedAt = now;
    await saveJob(ctx, job);
    await patchMeta(ctx, { nextSendAt: now + nextGapMs(settings.gapMinSec, settings.gapMaxSec, rand), consecutiveFailures: consecutive, pausedUntil });
    await refreshProductStatus(ctx, product.id);
    if (state === 'pending') {
      count('posts_retry');
      logLine('warn', 'post.retry', `post retry: ${e.message}`, { tenant: ctx.id, jobId: job.id, productId: product.id, kind: e.kind, attempts: job.attempts, error: e.message });
    } else {
      count('posts_failed');
      logLine('error', 'post.failed', `post failed: ${e.message}`, { tenant: ctx.id, jobId: job.id, productId: product.id, kind: e.kind, attempts: job.attempts, error: e.message });
    }
    return state === 'pending' ? { kind: 'retry', jobId: job.id, error: e.message } : { kind: 'failed', jobId: job.id, error: e.message };
  }
}

// ── recovery and housekeeping ───────────────────────────────────────────────

/**
 * Jobs left "sending" by a crash or restart. We can't know whether the post actually went out, and
 * a double post looks worse than a missed one, so they're marked failed for the owner to check.
 */
export async function recoverStale(ctx: TenantContext, now = Date.now()): Promise<number> {
  let n = 0;
  for (const j of await listJobs(ctx, 'sending')) {
    j.state = 'failed';
    j.error = 'Interrupted while sending. Check the group, then retry if it is missing.';
    j.finishedAt = now;
    await saveJob(ctx, j);
    await refreshProductStatus(ctx, j.productId);
    n++;
  }
  return n;
}

export async function retryFailed(ctx: TenantContext, now = Date.now()): Promise<number> {
  let n = 0;
  for (const j of await listJobs(ctx, 'failed')) {
    j.state = 'pending';
    j.attempts = 0;
    j.notBefore = now;
    j.error = null;
    j.finishedAt = undefined;
    await saveJob(ctx, j);
    await refreshProductStatus(ctx, j.productId);
    n++;
  }
  return n;
}

export async function clearFailed(ctx: TenantContext, now = Date.now()): Promise<number> {
  let n = 0;
  for (const j of await listJobs(ctx, 'failed')) {
    j.state = 'skipped';
    j.finishedAt = now;
    await saveJob(ctx, j);
    await refreshProductStatus(ctx, j.productId);
    n++;
  }
  return n;
}

export interface QueueSummary {
  enabled: boolean;
  pending: number;
  sending: number;
  failed: number;
  sentToday: number;
  limitToday: number;
  nextSendAt: number;
  pausedUntil: number;
}

export async function queueSummary(ctx: TenantContext, now = Date.now()): Promise<QueueSummary> {
  const [jobs, settings, meta] = await Promise.all([listJobs(ctx), getSettings(ctx), getMeta(ctx)]);
  const by = (s: PostJob['state']) => jobs.filter((j) => j.state === s).length;
  return {
    enabled: settings.postingEnabled,
    pending: by('pending'),
    sending: by('sending'),
    failed: by('failed'),
    sentToday: await sentOn(ctx, localParts(now, config.timeZone).day),
    limitToday: dailyLimit({ dailyCap: settings.dailyCap, createdAt: ctx.tenant.createdAt, now }),
    nextSendAt: meta.nextSendAt,
    pausedUntil: meta.pausedUntil,
  };
}
