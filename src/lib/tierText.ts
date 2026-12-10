import { formatMoney, type Tier } from './pricingEngine.js';

/**
 * Read a markup table the way a reseller would write it:
 *   #1000-7000 add 30 percent
 *   # 7,100-12,000 add 25 percent
 *   #20000 upward 21 percent
 * One band per line (or separated by ; or ", "). Each band is "up to and including" its top price, so a price
 * that falls between two bands (7,050 here) uses the NEXT band.
 */

export type TierParse = { ok: true; tiers: Tier[]; notes: string[] } | { ok: false; error: string };

// "and above": the words, or a plus sitting right after a price ("20000+ 21%"). A plus in front of the percentage ("+30%") is not.
const OPEN = /\b(upwards?|and above|above|over|and over|or more)\b|(?<=\d|\dk)\+/i;
const CAP = /\b(up\s*to|upto|below|under|less than|max(imum)?)\b/i;

const num = (s: string): number => Number(s.replace(/,/g, ''));

export function parseTierText(text: string): TierParse {
  const segments = text.split(/\n|;|,\s+/).map((s) => s.trim()).filter(Boolean);
  if (segments.length === 0) return { ok: false, error: 'Send one band per line, like: 1000-7000 add 30 percent' };

  const rows: Array<{ upTo: number | null; pct: number }> = [];
  for (const seg of segments) {
    // numbers like 7,100 or 12000 or 5k; the percentage is the LAST number on the line
    const cleaned = seg.replace(/[₦#]|\bn(?=\s?\d)/gi, ' ');
    const nums = [...cleaned.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(k\b)?/gi)].map((m) => ({ v: num(m[1]) * (m[2] ? 1000 : 1) }));
    if (nums.length < 2) return { ok: false, error: `I couldn’t read “${seg}”. Write it like: 1000-7000 add 30 percent` };
    const pct = nums[nums.length - 1].v;
    const bounds = nums.slice(0, -1).map((n) => n.v);
    if (!(pct >= 0 && pct <= 500)) return { ok: false, error: `“${seg}”: the percentage must be between 0 and 500.` };

    if (OPEN.test(seg) && !CAP.test(seg)) rows.push({ upTo: null, pct });
    else rows.push({ upTo: Math.max(...bounds), pct });
  }

  rows.sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity));
  if (rows.filter((r) => r.upTo === null).length > 1) return { ok: false, error: 'Only one band can be “and above”.' };

  for (let i = 1; i < rows.length; i++) {
    if (rows[i].upTo === rows[i - 1].upTo) return { ok: false, error: `Two bands end at the same price (${rows[i].upTo ?? 'upward'}). Each band needs a different top price.` };
  }
  const tiers: Tier[] = rows.map((r) => ({ upTo: r.upTo, markupPercent: r.pct }));
  const notes: string[] = [];
  if (tiers[tiers.length - 1].upTo !== null) notes.push('Prices above your last band use your default markup %.');
  notes.push('A price that falls between two bands (for example 7,050 between 7,000 and 7,100) uses the next band up.');
  return { ok: true, tiers, notes };
}

/** One readable line per band. */
export function describeTiers(tiers: Tier[], symbol: string): string[] {
  let prev = 0;
  return tiers.map((t) => {
    const pct = `+${t.markupPercent}%`;
    const line = t.upTo === null ? `above ${formatMoney(prev, symbol)} → ${pct}` : prev === 0 ? `up to ${formatMoney(t.upTo, symbol)} → ${pct}` : `${formatMoney(prev + 1, symbol)} to ${formatMoney(t.upTo, symbol)} → ${pct}`;
    if (t.upTo !== null) prev = t.upTo;
    return line;
  });
}
