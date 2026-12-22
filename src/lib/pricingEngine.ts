/** Pure pricing rules: vendor cost in, the reseller's selling price out. */

export interface Tier {
  /** Applies to costs up to and including this amount; null = everything above the previous tiers. */
  upTo: number | null;
  markupPercent: number;
  /** A flat profit for this band (price = vendor price + this amount, no rounding). When set, markupPercent is not used. */
  addAmount?: number;
}

export interface PricingRules {
  markupPercent: number;
  /** Flat amount added after the percentage. */
  fixedAdd: number;
  /** Optional cost bands; the first matching band's percentage replaces markupPercent. */
  tiers: Tier[];
  /** Round to a multiple of this (0 = no rounding). */
  roundingStep: number;
  /** 'up' never rounds below the margin you asked for. */
  roundingMode: 'up' | 'nearest';
  /** Never earn less than this per item. */
  minMargin: number;
}

export const DEFAULT_RULES: PricingRules = {
  markupPercent: 0,
  fixedAdd: 0,
  tiers: [],
  roundingStep: 100,
  roundingMode: 'up',
  minMargin: 0,
};

/** The price the bands give this exact cost, on its own (before the "never below a cheaper item" rule). */
export function bandPrice(cost: number, rules: PricingRules): number {
  if (!(cost > 0)) return cost;
  const tier = rules.tiers.find((t) => t.upTo === null || cost <= t.upTo);
  const percent = tier ? tier.markupPercent : rules.markupPercent;
  const flat = tier?.addAmount;     // a band that promises an exact profit

  let price = flat !== undefined ? cost + flat : cost * (1 + percent / 100) + rules.fixedAdd;
  if (price - cost < rules.minMargin) price = cost + rules.minMargin;

  const step = rules.roundingStep;
  if (step > 0 && flat === undefined) {      // an exact profit is never rounded: "make 1,500" means 1,500
    price = rules.roundingMode === 'up' ? Math.ceil(price / step - 1e-9) * step : Math.round(price / step) * step;
  }
  if (price < cost) price = cost;
  return Math.round(price * 100) / 100;
}

/**
 * Vendor cost in, selling price out. Bands alone can price a dearer item below a cheaper one: just over a band's
 * top the percentage drops, so a ₦7,050 item (25%) would sell for less than a ₦7,000 item (30%). A selling price
 * therefore never falls below what any cheaper band-top sells for: just above an edge the price stays level until
 * the lower percentage has caught up. Costs the bands already price sensibly are untouched.
 */
export function resalePrice(cost: number, rules: PricingRules): number {
  let price = bandPrice(cost, rules);
  if (!(cost > 0)) return price;
  for (const t of rules.tiers) if (t.upTo !== null && t.upTo < cost) price = Math.max(price, bandPrice(t.upTo, rules));
  return price;
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  '#': '₦', N: '₦', NGN: '₦', naira: '₦', '₦': '₦',
  $: '$', USD: '$', usd: '$', dollar: '$', dollars: '$',
  GHS: 'GH₵', ghs: 'GH₵', '₵': 'GH₵', 'GH₵': 'GH₵', cedi: 'GH₵', cedis: 'GH₵',
  '£': '£', '€': '€',
};

/** Normalise whatever the vendor wrote ("#", "N", "naira") to a display symbol. */
export const symbolFor = (written: string | null | undefined, fallback: string): string =>
  (written && CURRENCY_SYMBOLS[written]) || fallback;

export function formatMoney(value: number, symbol: string): string {
  const body = Number.isInteger(value)
    ? value.toLocaleString('en-US')
    : value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${symbol}${body}`;
}
