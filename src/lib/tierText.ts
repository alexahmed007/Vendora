import { formatMoney, type Tier } from './pricingEngine.js';

/**
 * Read a markup table the way a reseller would write it:
 *   #1000-7000 add 30 percent
 *   # 7,100-12,000 add 25 percent
 *   #20000 upward 21 percent
 * or as a flat profit instead of a percentage:
 *   1000-5000 add 1500          (a bare number above 500 is an amount: a percentage can't be that big)
 *   5k-10k add ₦2,000           5k-10k add 2k            10000 upward add 3000 flat
 * A number up to 100 with no sign is a percentage (the old way of writing it); 101 to 500 with no sign is ambiguous, so it is asked.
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

  const rows: Array<{ upTo: number | null; pct: number; amount?: number }> = [];
  for (const seg of segments) {
    // numbers like 7,100 or 12000 or 5k; the last number on the line is the markup (a percentage or a flat amount)
    const cleaned = seg.replace(/[₦#]|\bn(?=\s?\d)/gi, ' ');
    const nums = [...cleaned.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(k\b)?/gi)].map((m) => ({ v: num(m[1]) * (m[2] ? 1000 : 1), k: Boolean(m[2]), at: m.index ?? 0 }));
    if (nums.length < 2) return { ok: false, error: `I couldn’t read “${seg}”. Write it like: 1000-7000 add 30 percent  or  1000-5000 add 1500` };
    const last = nums[nums.length - 1];
    const bounds = nums.slice(0, -1).map((n) => n.v);

    const saysPercent = /%|\b(percent|percentage|pct|per\s*cent)\b/i.test(seg);
    // a ₦ / # / N sign right in front of the last number, a k after it, or a word like "flat"
    const signBefore = /(?:[₦#]|\bn)$/i.test(seg.slice(0, last.at).trimEnd());
    const saysAmount = last.k || signBefore || /\b(naira|flat|fixed|amount|profit)\b/i.test(seg);
    let isAmount: boolean;
    if (saysPercent && saysAmount) return { ok: false, error: `“${seg}”: is that a percentage or an amount? Use either ${last.v}% or ₦${last.v}, not both.` };
    else if (saysPercent) isAmount = false;
    else if (saysAmount) isAmount = true;
    else if (last.v > 500) isAmount = true;
    else if (last.v <= 100) isAmount = false;
    else return { ok: false, error: `“${seg}”: is ${last.v} a percentage or an amount? Write ${last.v}% for a percentage, or ₦${last.v} for a flat amount.` };

    if (isAmount) {
      if (!(last.v >= 0 && last.v <= 10_000_000)) return { ok: false, error: `“${seg}”: the amount must be between 0 and 10,000,000.` };
    } else if (!(last.v >= 0 && last.v <= 500)) return { ok: false, error: `“${seg}”: the percentage must be between 0 and 500.` };

    const upTo = OPEN.test(seg) && !CAP.test(seg) ? null : Math.max(...bounds);
    rows.push(isAmount ? { upTo, pct: 0, amount: last.v } : { upTo, pct: last.v });
  }

  rows.sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity));
  if (rows.filter((r) => r.upTo === null).length > 1) return { ok: false, error: 'Only one band can be “and above”.' };

  for (let i = 1; i < rows.length; i++) {
    if (rows[i].upTo === rows[i - 1].upTo) return { ok: false, error: `Two bands end at the same price (${rows[i].upTo ?? 'upward'}). Each band needs a different top price.` };
  }
  const tiers: Tier[] = rows.map((r) => (r.amount !== undefined ? { upTo: r.upTo, markupPercent: 0, addAmount: r.amount } : { upTo: r.upTo, markupPercent: r.pct }));
  const notes: string[] = [];
  if (tiers[tiers.length - 1].upTo !== null) notes.push('Prices above your last band use your default markup %.');
  if (tiers.some((t) => t.addAmount !== undefined)) notes.push('A band with an amount gives you exactly that profit (vendor price + amount), with no rounding.');
  notes.push('A price that falls between two bands (for example 7,050 between 7,000 and 7,100) uses the next band up.');
  return { ok: true, tiers, notes };
}

/** One readable line per band. */
export function describeTiers(tiers: Tier[], symbol: string): string[] {
  let prev = 0;
  return tiers.map((t) => {
    const pct = t.addAmount !== undefined ? `+${formatMoney(t.addAmount, symbol)} profit` : `+${t.markupPercent}%`;
    const line = t.upTo === null ? `above ${formatMoney(prev, symbol)} → ${pct}` : prev === 0 ? `up to ${formatMoney(t.upTo, symbol)} → ${pct}` : `${formatMoney(prev + 1, symbol)} to ${formatMoney(t.upTo, symbol)} → ${pct}`;
    if (t.upTo !== null) prev = t.upTo;
    return line;
  });
}
