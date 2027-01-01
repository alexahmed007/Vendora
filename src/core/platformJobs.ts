import { config } from '../config.js';
import { logLine } from './log.js';
import { runReminders } from './reminders.js';
import type { SessionManager } from './sessionManager.js';

/**
 * Work the platform does for its own business, not for any one reseller: one timer for the whole process.
 * A failing job is logged and never stops the others or the next round.
 */
export async function runPlatformJobs(sessions: SessionManager): Promise<void> {
  try {
    const r = await runReminders(sessions);
    if (r.sent.length || r.silent || r.failed.length) {
      logLine('info', 'reminders', `sent ${r.sent.length}, recorded ${r.silent} old, failed ${r.failed.length}`, { sent: r.sent.length, recorded: r.silent, failed: r.failed.length });
    }
  } catch (err) {
    logLine('error', 'reminders', (err as Error).message, { error: (err as Error).message });
  }
}

export function startPlatformJobs(sessions: SessionManager): void {
  setTimeout(() => void runPlatformJobs(sessions), 2 * 60_000).unref();           // give the control session time to connect first
  setInterval(() => void runPlatformJobs(sessions), config.platformJobMs).unref();
}
