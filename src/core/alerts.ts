import { EventEmitter } from 'node:events';
import { logLine } from './log.js';
import { count } from './metrics.js';

/**
 * Platform-level happenings that are not tied to one customer's data (e.g. "this number was rate-limited").
 * A plain event channel: nothing is stored and no socket or customer content travels through it.
 */
export const platformEvents = new EventEmitter();

/**
 * Notices for the platform admin, throttled so a flapping problem is one message an hour, not one a minute.
 * A notice that could not be delivered (the control session is down) is NOT counted as sent, so the next
 * occurrence tries again. Everything is also written to the console, which is what the host's logs keep.
 */
export class AdminAlerts {
  private readonly last = new Map<string, number>();

  constructor(
    private readonly send: (text: string) => Promise<boolean>,
    private readonly cooldownMs = 60 * 60_000,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Send `text` unless this `key` already went out within the cooldown. Returns true when it was delivered. */
  async raise(key: string, text: string): Promise<boolean> {
    count('alerts');
    logLine('warn', 'alert', text.replace(/\n/g, ' '));
    const now = this.clock();
    const prev = this.last.get(key);
    if (prev !== undefined && now - prev < this.cooldownMs) return false;
    const delivered = await this.send(text).catch(() => false);
    if (delivered) {
      this.last.set(key, now);
      if (this.last.size > 200) for (const k of [...this.last.keys()].slice(0, 100)) this.last.delete(k);   // bounded
    }
    return delivered;
  }

  /** The problem behind `key` is over: say so, but only if the admin was told about it. */
  async recovered(key: string, text: string): Promise<boolean> {
    if (!this.last.has(key)) return false;
    this.last.delete(key);
    return this.send(text).catch(() => false);
  }
}
