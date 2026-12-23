import { applyTemplate } from '../lib/captionTemplate.js';
import { cleanCaption } from '../lib/captionCleaner.js';
import { pickPrimary, parsePrices, type PriceMatch } from '../lib/priceParser.js';
import { DEFAULT_RULES, formatMoney, resalePrice, symbolFor, type PricingRules } from '../lib/pricingEngine.js';
import type { Product } from './catalog.js';
import type { TenantSettings } from './settings.js';
import type { VendorSource } from './vendors.js';

/** A vendor's own markup beats the price bands; the bands beat the flat default. */
export function rulesFor(settings: TenantSettings, vendor?: VendorSource | null): PricingRules {
  const vendorOverride = vendor?.markupPercent ?? null;
  return {
    ...DEFAULT_RULES,
    markupPercent: vendorOverride ?? settings.markupPercent,
    tiers: vendorOverride === null ? settings.priceTiers : [],
    roundingStep: settings.roundingStep,
  };
}

export interface Rendered {
  /** The caption the reseller would post: vendor contacts removed, prices replaced, contact line added. */
  caption: string;
  cost: number | null;
  /** Selling price of the main price (manual override wins). */
  price: number | null;
  removed: { phones: number; links: number; lines: number };
}

/**
 * Preview / final text for a product under the reseller's CURRENT settings, so changing markup or
 * contact line later changes every item that hasn't been posted yet.
 */
export function renderProduct(p: Product, settings: TenantSettings, vendor: VendorSource | null, opts: { template?: boolean } = {}): Rendered {
  const rules = rulesFor(settings, vendor);
  const primary = pickPrimary(parsePrices(p.rawCaption));

  const price = (cost: number, m: PriceMatch): number => {
    if (p.manualPrice !== null && primary && m.start === primary.start) return p.manualPrice;
    // The rounding step is in the reseller's own currency; leave foreign-currency prices unrounded.
    const foreign = symbolFor(m.currency, settings.currencySymbol) !== settings.currencySymbol;
    return resalePrice(cost, foreign ? { ...rules, tiers: [], roundingStep: 0 } : rules); // the bands are in your own currency
  };

  const cleaned = cleanCaption(p.rawCaption, {
    contactLine: settings.contactLine,
    currencySymbol: settings.currencySymbol,
    resale: price,
    stripPhrases: vendor?.stripPhrases,
  });

  const sellPrice = cleaned.primary ? price(cleaned.primary.value, cleaned.primary) : null;
  // The reseller's own header/footer wrap the cleaned caption (not used where the text is only facts for the assistant).
  const vars = { price: sellPrice === null ? '' : formatMoney(sellPrice, settings.currencySymbol), brand: settings.brandName, contact: settings.contactLine };
  const header = opts.template === false ? '' : applyTemplate(settings.captionHeader, vars);
  const footer = opts.template === false ? '' : applyTemplate(settings.captionFooter, vars);
  return {
    caption: [header, cleaned.text, footer].filter(Boolean).join('\n\n'),
    cost: cleaned.primary?.value ?? null,
    price: sellPrice,
    removed: cleaned.removed,
  };
}
