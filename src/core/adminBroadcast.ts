import { config } from '../config.js';
import { nextGapMs } from '../lib/postingPolicy.js';
import { listTenants, type TenantRecord } from '../store/tenants.js';
import { messageCustomer, notifyAdmin, type SendResult } from './adminNotify.js';
import { isControlTenant } from './billing.js';
import { logLine } from './log.js';
import type { SessionManager } from './sessionManager.js';

/**
 * A notice from the admin to their customers (a maintenance window, a new feature, a price change).
 * Goes to customers whose plan is live or waiting to be linked: not to paused customers (stopped on purpose)
 * and not to expired ones (that is what renewal reminders are for). One at a time, spaced apart like any other
 * bulk sending, in the background. If the process restarts mid-way the rest are NOT resumed: the admin is told
 * how many went out and can send again to the others.
 */
export const noticeAudience = (tenants: TenantRecord[]): TenantRecord[] =>
  tenants.filter((t) => !isControlTenant(t) && (t.status === 'active' || t.status === 'pending' || t.status === 'needs_relink')).sort((a, b) => a.id.localeCompare(b.id));

export interface NoticeDeps {
  send?: (t: TenantRecord, text: string) => Promise<SendResult>;
  notify?: (text: string) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  gapMs?: number;
}

export interface NoticeResult { sent: string[]; failed: string[]; notSent: string[] }

let running = false;   // one notice at a time for the whole platform

export async function startNotice(
  sessions: SessionManager,
  text: string,
  deps: NoticeDeps = {},
): Promise<{ state: 'busy' } | { state: 'none' } | { state: 'started'; count: number; done: Promise<NoticeResult> }> {
  if (running) return { state: 'busy' };
  const audience = noticeAudience(await listTenants());
  if (!audience.length) return { state: 'none' };
  running = true;

  const send = deps.send ?? ((t, body) => messageCustomer(sessions, t.number, body));
  const notify = deps.notify ?? ((body) => notifyAdmin(sessions, body));
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));

  const done = (async (): Promise<NoticeResult> => {
    const result: NoticeResult = { sent: [], failed: [], notSent: [] };
    try {
      for (const [i, t] of audience.entries()) {
        if (i > 0) await sleep(deps.gapMs ?? nextGapMs(config.reminderGapMinSec, config.reminderGapMaxSec));
        const r = await send(t, text);
        if (r === 'sent') result.sent.push(t.id);
        else if (r === 'failed') result.failed.push(t.id);
        else { result.notSent.push(...audience.slice(i).map((x) => x.id)); break; }      // the control session went down: stop, don't pretend
      }
    } catch (err) {
      logLine('error', 'notice', (err as Error).message, { error: (err as Error).message });
      result.notSent.push(...audience.filter((x) => ![...result.sent, ...result.failed].includes(x.id)).map((x) => x.id));
    } finally {
      running = false;
    }
    await notify([
      `📣 Notice sent to ${result.sent.length} of ${audience.length} customer${audience.length === 1 ? '' : 's'}.`,
      result.failed.length ? `Not delivered (check the number): ${result.failed.join(', ')}.` : '',
      result.notSent.length ? `Not sent (your session went offline): ${result.notSent.join(', ')}. Send again to reach them.` : '',
    ].filter(Boolean).join('\n')).catch(() => false);
    return result;
  })();
  return { state: 'started', count: audience.length, done };
}
