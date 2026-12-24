import { parsePrices } from './priceParser.js';

/**
 * A short item name for messages, taken from a caption: the first line that says something, with every
 * price removed (the vendor's wholesale price must never reach a customer, and the reseller's own price is
 * shown separately), plus emoji clutter and dangling words like "price:".
 */
const DANGLING = /(?:\b(?:price|prices|now|only|at|for|going for|selling|sells|na)\b|[@=:\-–—|/])\s*$/iu;

function tidy(line: string): string {
  let t = line;
  // Cut price tokens out from the end so earlier offsets stay valid. A bare low-confidence number
  // ("Iphone 13", "Ssk50") is part of the name, so it stays.
  const spans = parsePrices(t).filter((m) => m.confidence !== 'low' || m.currency !== null).sort((a, b) => b.start - a.start);
  for (const m of spans) t = `${t.slice(0, m.start)} ${t.slice(m.end)}`;
  t = t.replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 4 && DANGLING.test(t); i++) t = t.replace(DANGLING, '').trim();
  return t.replace(/^[^\p{L}\p{N}]+/u, '').replace(/[^\p{L}\p{N})\]]+$/u, '').trim();
}

export function captionTitle(caption: string, max = 50): string {
  for (const line of caption.split('\n')) {
    const t = tidy(line);
    if (t.length >= 2) return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
  }
  return 'item';
}
