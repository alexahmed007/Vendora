import { config } from '../config.js';
import { inQuietHours, localParts, nextGapMs } from '../lib/postingPolicy.js';
import { listTenants, patchTenant, type TenantRecord } from '../store/tenants.js';
import { messageCustomer, notifyAdmin } from './adminNotify.js';
import { DAY, fmtDate, isControlTenant } from './billing.js';
import type { SessionManager } from './sessionManager.js';

/**
 * Renewal reminders: the admin's customers hear from the control tenant 3 days and 1 day before their plan ends,
 * and once after it has ended. Each is sent at most once per end date (the markers live on the tenant record and
 * are keyed by that date, so a payment, which moves the date, starts a fresh set). Never sent in quiet hours,
 * never to the control tenant or to customers the admin paused, a few per run and spaced apart.
 */
export type ReminderKey = '3d' | '1d' | 'expired';

const STEPS: Array<{ key: '3d' | '1d'; ms: number }> = [{ key: '3d', ms: 3 * DAY }, { key: '1d', ms: DAY }];
/** How long after the end date a "your plan has ended" notice is still worth sending. */
const EXPIRED_NOTICE_WINDOW_MS = 3 * DAY;

export interface Due { key: ReminderKey; /** Markers to record, so nothing earlier is sent later. */ mark: ReminderKey[]; /** Too old to send: just record it. */ silent: boolean }

export function dueReminder(t: TenantRecord, now: number): Due | null {
  if (isControlTenant(t) || t.expiresAt === null || t.status === 'paused') return null;
  const done = new Set<string>(t.reminded?.for === t.expiresAt ? t.reminded.sent : []);

  if (t.expiresAt > now) {
    const left = t.expiresAt - now;
    const tightest = [...STEPS].reverse().find((s) => left <= s.ms);      // 1d beats 3d once both apply
    if (!tightest || done.has(tightest.key)) return null;
    return { key: tightest.key, mark: STEPS.filter((s) => s.ms >= tightest.ms).map((s) => s.key), silent: false };
  }
  if (done.has('expired')) return null;
  return { key: 'expired', mark: ['3d', '1d', 'expired'], silent: now - t.expiresAt > EXPIRED_NOTICE_WINDOW_MS };
}

export function reminderText(t: TenantRecord, key: ReminderKey): string {
  const who = t.label?.trim() ? ` ${t.label.trim()}` : '';
  const date = fmtDate(t.expiresAt!);
  const how = config.renewalInfo ? `\n\n${config.renewalInfo}` : '\n\nReply to this message to renew.';
  if (key === 'expired') return `Hi${who}. Your ${config.platformName} plan ended on *${date}*, so it has stopped posting and answering customers. Renew and it starts again straight away; your items and settings are kept.${how}`;
  if (key === '1d') return `Hi${who}! Your ${config.platformName} plan ends *tomorrow* (${date}). Renew today so nothing stops.${how}`;
  return `Hi${who}! 👋 Your ${config.platformName} plan runs until *${date}*, 3 days from now. Renew before then and everything keeps running without a break.${how}`;
}

export interface ReminderDeps {
  now?: number;
  /** Test hook: how a message reaches a customer. Default: from the control tenant. */
  send?: (t: TenantRecord, text: string) => Promise<'sent' | 'offline' | 'failed'>;
  notify?: (text: string) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  gapMs?: number;
}

export interface ReminderRun {
  skipped: 'off' | 'quiet' | 'offline' | null;
  sent: Array<{ id: string; key: ReminderKey }>;
  /** Old end dates recorded without sending anything. */
  silent: number;
  failed: string[];
}

const MAX_FAILS = 3;

export async function runReminders(sessions: SessionManager, deps: ReminderDeps = {}): Promise<ReminderRun> {
  const now = deps.now ?? Date.now();
  const run: ReminderRun = { skipped: null, sent: [], silent: 0, failed: [] };
  if (!config.remindersEnabled) return { ...run, skipped: 'off' };
  if (inQuietHours(localParts(now, config.timeZone).hour, config.reminderQuietStart, config.reminderQuietEnd)) return { ...run, skipped: 'quiet' };

  const send = deps.send ?? ((t, text) => messageCustomer(sessions, t.number, text));
  const notify = deps.notify ?? ((text) => notifyAdmin(sessions, text));
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));

  const todo = (await listTenants())
    .map((t) => ({ t, due: dueReminder(t, now) }))
    .filter((x): x is { t: TenantRecord; due: Due } => x.due !== null)
    .sort((a, b) => a.t.expiresAt! - b.t.expiresAt!);                    // the most urgent first

  const record = (t: TenantRecord, due: Due, fails = 0) =>
    patchTenant(t.id, { reminded: { for: t.expiresAt!, sent: [...new Set([...(t.reminded?.for === t.expiresAt ? t.reminded.sent : []), ...due.mark])], fails } });

  for (const { t, due } of todo.filter((x) => x.due.silent)) { await record(t, due); run.silent++; }

  let sentThisRun = 0;
  for (const { t, due } of todo.filter((x) => !x.due.silent)) {
    if (sentThisRun >= config.reminderMaxPerRun) break;                   // the rest wait for the next run
    if (sentThisRun > 0) await sleep(deps.gapMs ?? nextGapMs(config.reminderGapMinSec, config.reminderGapMaxSec));
    const r = await send(t, reminderText(t, due.key));
    if (r === 'offline') { run.skipped = 'offline'; break; }              // the control session is down: try again next run
    if (r === 'failed') {
      const fails = (t.reminded?.for === t.expiresAt ? t.reminded.fails ?? 0 : 0) + 1;
      if (fails >= MAX_FAILS) { await record(t, due, fails); run.failed.push(`${t.id} (gave up after ${fails} tries)`); }
      else { await patchTenant(t.id, { reminded: { for: t.expiresAt!, sent: t.reminded?.for === t.expiresAt ? t.reminded.sent : [], fails } }); run.failed.push(`${t.id} (will retry)`); }
      continue;
    }
    await record(t, due);
    run.sent.push({ id: t.id, key: due.key });
    sentThisRun++;
  }

  if (run.sent.length || run.failed.length) {
    const label: Record<ReminderKey, string> = { '3d': '3 days left', '1d': '1 day left', expired: 'plan ended' };
    await notify([
      run.sent.length ? `📨 Renewal reminders sent: ${run.sent.map((s) => `${s.id} (${label[s.key]})`).join(', ')}.` : '',
      run.failed.length ? `⚠️ Reminder not delivered: ${run.failed.join(', ')}. Check the number.` : '',
    ].filter(Boolean).join('\n'));
  }
  return run;
}
