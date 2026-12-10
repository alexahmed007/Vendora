import { formatMoney } from './pricingEngine.js';

/**
 * The order conversation as a small state machine (pure, no model involved, so it is predictable):
 *   quantity -> name -> address -> confirm.
 * A customer can cancel at any time; two unusable answers in a row hand the chat to the owner.
 */

export type Step = 'qty' | 'name' | 'address' | 'confirm';

export interface Draft {
  step: Step;
  productId: string;
  title: string;
  unitPrice: number;
  /** Units in stock, or null when the reseller doesn't track stock. */
  stock: number | null;
  qty: number;
  name: string;
  address: string;
  /** Consecutive answers that couldn't be used. */
  strikes: number;
}

export interface FlowEnv {
  /** The customer's WhatsApp name, offered as the default order name. */
  pushName: string;
  deliveryFee: number;
  symbol: string;
}

export type FlowEvent = 'asked' | 'cancelled' | 'confirmed' | 'handoff';
export interface FlowResult {
  draft: Draft | null;
  reply: string;
  event: FlowEvent;
}

const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, a: 1, an: 1, single: 1, double: 2, pair: 2, dozen: 12 };

/** "2", "two", "I want 3 kettles". Returns null when there is no single clear number 1 to 99. */
export function parseQty(text: string): number | null {
  const t = text.toLowerCase();
  const digits = [...t.matchAll(/(?<![\d,.])(\d{1,2})(?![\d,.]|\s?(k\b|naira|ngn|₦|#))/g)].map((m) => Number(m[1])).filter((n) => n >= 1);
  if (digits.length === 1) return digits[0];
  if (digits.length > 1) return null;
  const words = [...t.matchAll(/\b(one|two|three|four|five|six|seven|eight|nine|ten|single|double|pair|dozen)\b/g)].map((m) => WORD_NUMBERS[m[1]]);
  return words.length === 1 ? words[0] : null;
}

export const isCancelWord = (t: string) => /^(cancel|stop|no|nope|never ?mind|forget it|leave it|i changed my mind|not (now|again)|abeg (stop|cancel)|no need)[\s.!]*$/i.test(t.trim());
export const isYes = (t: string) => /^(yes|yeah|yep|yea|yup|ok(ay)?|sure|confirm(ed)?|correct|that'?s right|go ahead|proceed|done|abeg (yes|confirm)|i confirm)[\s.!👍]*$/iu.test(t.trim());
const isPickup = (t: string) => /\b(pick ?up|i will (come|pick)|i'?ll (come|pick)|collect (it )?myself|no delivery)\b/i.test(t);

const money = (n: number, e: FlowEnv) => formatMoney(n, e.symbol);

export function summaryText(d: Draft, e: FlowEnv): string {
  const fee = d.address === 'Pickup' ? 0 : e.deliveryFee;
  const subtotal = d.qty * d.unitPrice;
  return [
    '🧾 *Order summary*',
    `${d.qty} × ${d.title} — ${money(subtotal, e)}`,
    d.address === 'Pickup' ? 'Pickup (no delivery fee)' : fee > 0 ? `Delivery: ${money(fee, e)}` : '',
    `*Total: ${money(subtotal + fee, e)}*`,
    `Name: ${d.name}`,
    `Address: ${d.address}`,
    '',
    'Reply *yes* to confirm, or *cancel*.',
  ].filter((l) => l !== '' || true).join('\n').replace(/\n{3,}/g, '\n\n');
}

const askQty = (d: Draft, e: FlowEnv, lead: string) =>
  `${lead}${d.stock !== null && d.stock > 0 && d.stock <= 5 ? ` (only ${d.stock} left)` : ''}\nHow many would you like? Send a number, or *cancel*.`;
const askName = (e: FlowEnv) => (e.pushName ? `What name should I put on the order? Reply with the name, or *ok* to use “${e.pushName}”.` : 'What name should I put on the order?');
const askAddress = (e: FlowEnv) => `Please send your delivery address (area, street and a landmark).${e.deliveryFee > 0 ? ` Delivery fee: ${money(e.deliveryFee, e)}.` : ''}`;

/** Where to pick up after a side question was answered. */
export function nudgeText(d: Draft): string {
  const what = d.step === 'qty' ? 'the quantity (a number)' : d.step === 'name' ? 'the name for your order' : d.step === 'address' ? 'your delivery address' : '*yes* to confirm';
  return `↩️ Still want to order the ${d.title}? Reply with ${what}, or *cancel*.`;
}

export function startDraft(item: { productId: string; title: string; unitPrice: number; stock: number | null }, text: string, e: FlowEnv): FlowResult {
  const d: Draft = { step: 'qty', productId: item.productId, title: item.title, unitPrice: item.unitPrice, stock: item.stock, qty: 1, name: '', address: '', strikes: 0 };
  const lead = `Great choice! 🎉 *${item.title}* is ${money(item.unitPrice, e)}.`;
  const q = parseQty(text);
  if (q !== null) {
    if (d.stock !== null && q > d.stock) return { draft: d, reply: `${lead} Sorry, only ${d.stock} ${d.stock === 1 ? 'is' : 'are'} left. Reply with ${d.stock} or less, or *cancel*.`, event: 'asked' };
    d.qty = q;
    d.step = 'name';
    return { draft: d, reply: `${lead} ${q} noted.\n${askName(e)}`, event: 'asked' };
  }
  return { draft: d, reply: askQty(d, e, lead), event: 'asked' };
}

/** A non-answer: ask again once, hand over to the owner after two. */
const unusable = (d: Draft, again: string): FlowResult => {
  const strikes = d.strikes + 1;
  if (strikes >= 2) return { draft: null, reply: 'I’m having trouble with that, so I’ve asked the owner to continue with you personally 🙏', event: 'handoff' };
  return { draft: { ...d, strikes }, reply: again, event: 'asked' };
};

export function advanceDraft(d: Draft, text: string, e: FlowEnv): FlowResult {
  const t = text.trim();
  if (isCancelWord(t)) return { draft: null, reply: 'No problem, I’ve cancelled that. Message me anytime 😊', event: 'cancelled' };
  const ok = (next: Draft, reply: string): FlowResult => ({ draft: { ...next, strikes: 0 }, reply, event: 'asked' });

  switch (d.step) {
    case 'qty': {
      const q = parseQty(t);
      if (q === null) return unusable(d, 'Please send just a number, like *2*, or *cancel*.');
      if (d.stock !== null && q > d.stock) return { draft: { ...d, strikes: 0 }, reply: `Sorry, only ${d.stock} ${d.stock === 1 ? 'is' : 'are'} left. Reply with ${d.stock} or less, or *cancel*.`, event: 'asked' };
      return ok({ ...d, qty: q, step: 'name' }, `${q} × ${d.title} noted. ${askName(e)}`);
    }
    case 'name': {
      let name = '';
      if (isYes(t) && e.pushName) name = e.pushName;
      else if (/\p{L}/u.test(t) && t.length >= 2 && t.length <= 60 && !t.includes('?')) name = t.replace(/\s+/g, ' ');
      if (!name) return unusable(d, 'Please reply with the name for the order.');
      return ok({ ...d, name, step: 'address' }, askAddress(e));
    }
    case 'address': {
      const address = isPickup(t) ? 'Pickup' : t.length >= 6 && t.length <= 200 && !t.includes('?') ? t.replace(/\s+/g, ' ') : '';
      if (!address) return unusable(d, 'Please send your full delivery address (area, street and a landmark).');
      const next = { ...d, address, step: 'confirm' as Step };
      return ok(next, summaryText(next, e));
    }
    case 'confirm': {
      if (isYes(t)) return { draft: d, reply: '', event: 'confirmed' };
      return unusable(d, `${summaryText(d, e)}`);
    }
  }
}
