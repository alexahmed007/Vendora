import { localParts } from './postingPolicy.js';

const HOUR = 3_600_000;

/**
 * The next moment the local clock shows `hour`:00 (strictly after `now`), in the given time zone.
 * Steps by 15 minutes so zones that are not a whole number of hours from UTC (India +5:30, Nepal +5:45) work too.
 */
const localMinute = (ts: number, timeZone: string): number => Number(new Intl.DateTimeFormat('en-US', { timeZone, minute: '2-digit' }).format(new Date(ts)));

export function nextLocalHour(now: number, timeZone: string, hour: number): number {
  const STEP = 15 * 60_000;
  let t = (Math.floor(now / STEP) + 1) * STEP;
  for (let i = 0; i < 4 * 49; i++, t += STEP) {
    const p = localParts(t, timeZone);
    if (p.hour === hour && localMinute(t, timeZone) === 0) return t;
  }
  return now + 24 * HOUR;
}

/** "today at 18:00" / "tomorrow at 06:00" / "on 2026-12-30 at 18:00", in the given zone. */
export function whenText(ts: number, now: number, timeZone: string): string {
  const at = localParts(ts, timeZone), today = localParts(now, timeZone), tomorrow = localParts(now + 24 * HOUR, timeZone);
  const hh = `${String(at.hour).padStart(2, '0')}:00`;
  return at.day === today.day ? `today at ${hh}` : at.day === tomorrow.day ? `tomorrow at ${hh}` : `on ${at.day} at ${hh}`;
}
