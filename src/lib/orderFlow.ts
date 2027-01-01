import { formatMoney } from './pricingEngine.js';

/**
 * The order conversation as a small state machine (pure, no model involved, so it is predictable):
 *   quantity -> name -> address -> confirm.
 * After the summary the customer can reply *add* (or name another item) to put up to MAX_LINES items in one order:
 * the extra item gets its own quantity question, then the summary comes back (name and address are not asked again).
 * A customer can cancel at any time; two unusable answers in a row hand the chat to the owner.
 */

export type Step = 'qty' | 'name' | 'address' | 'confirm' | 'additem';

/** One item in the order. */
export interface DraftLine {
  productId: string;
  title: string;
  unitPrice: number;
  /** Units in stock, or null when the reseller doesn't track stock. */
  stock: number | null;
  qty: number;
}

/** The item a customer's message points at, when the assistant could tell (see aicare: `fresh` = named in THIS message, not remembered). */
export interface ItemRef { productId: string; title: string; unitPrice: number | null; stock: number | null; soldOut: boolean }

/** Most different items in one order. More than that is for the owner to sort out. */
export const MAX_LINES = 5;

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
  /** Further items, after the first (which lives in the fields above). Absent for a one-item order. */
  extra?: DraftLine[];
  /** The extra item whose quantity is being asked right now (step 'qty' with this set means "how many of THIS one"). */
  adding?: { productId: string; title: string; unitPrice: number; stock: number | null } | null;
}

/** Every item in the order, first one first. */
export const linesOf = (d: Draft): DraftLine[] => [{ productId: d.productId, title: d.title, unitPrice: d.unitPrice, stock: d.stock, qty: d.qty }, ...(d.extra ?? [])];

/** A draft made of exactly these lines (the first becomes the main item), keeping the customer's answers so far. */
function rebuild(d: Draft, lines: DraftLine[], over: Partial<Draft> = {}): Draft {
  const [first, ...rest] = lines;
  return { ...d, productId: first.productId, title: first.title, unitPrice: first.unitPrice, stock: first.stock, qty: first.qty, extra: rest.length ? rest : undefined, adding: null, strikes: 0, ...over };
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
const isNoMore = (t: string) => /^(no|nope|nothing( else)?|that'?s all|that is all|done|no more|skip|never ?mind)[\s.!]*$/i.test(t.trim());
const wantsAdd = (t: string) => /^(add|also|plus|another|one more|and\b|i (also )?(want|need)|can i (also )?(add|get|have)|please add)/i.test(t.trim()) || /\badd\b/i.test(t);
const isPickup = (t: string) => /\b(pick ?up|i will (come|pick)|i'?ll (come|pick)|collect (it )?myself|no delivery)\b/i.test(t);

const money = (n: number, e: FlowEnv) => formatMoney(n, e.symbol);

export function summaryText(d: Draft, e: FlowEnv): string {
  const fee = d.address === 'Pickup' ? 0 : e.deliveryFee;
  const lines = linesOf(d);
  const subtotal = lines.reduce((n, l) => n + l.qty * l.unitPrice, 0);
  return [
    '🧾 *Order summary*',
    ...lines.map((l) => `${l.qty} × ${l.title} — ${money(l.qty * l.unitPrice, e)}`),
    d.address === 'Pickup' ? 'Pickup (no delivery fee)' : fee > 0 ? `Delivery: ${money(fee, e)}` : '',
    `*Total: ${money(subtotal + fee, e)}*`,
    `Name: ${d.name}`,
    `Address: ${d.address}`,
    '',
    lines.length < MAX_LINES ? 'Reply *yes* to confirm, *add* to add another item, or *cancel*.' : 'Reply *yes* to confirm, or *cancel*.',
  ].filter((l) => l !== '' || true).join('\n').replace(/\n{3,}/g, '\n\n');
}

const askQty = (d: Draft, e: FlowEnv, lead: string) =>
  `${lead}${d.stock !== null && d.stock > 0 && d.stock <= 5 ? ` (only ${d.stock} left)` : ''}\nHow many would you like? Send a number, or *cancel*.`;
const askName = (e: FlowEnv) => (e.pushName ? `What name should I put on the order? Reply with the name, or *ok* to use “${e.pushName}”.` : 'What name should I put on the order?');
const askAddress = (e: FlowEnv) => `Please send your delivery address (area, street and a landmark).${e.deliveryFee > 0 ? ` Delivery fee: ${money(e.deliveryFee, e)}.` : ''}`;

/** Where to pick up after a side question was answered. */
export function nudgeText(d: Draft): string {
  const what = d.step === 'additem' ? 'the name of the item to add (or *no*)' : d.step === 'qty' ? 'the quantity (a number)' : d.step === 'name' ? 'the name for your order' : d.step === 'address' ? 'your delivery address' : '*yes* to confirm';
  const subject = linesOf(d).length > 1 || d.adding ? 'complete your order' : `order the ${d.title}`;
  return `↩️ Still want to ${subject}? Reply with ${what}, or *cancel*.`;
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

/** Back to the summary (name and address are already known), with a short lead-in. */
const backToSummary = (d: Draft, e: FlowEnv, lead: string): FlowResult => {
  const next = rebuild(d, linesOf(d), { step: 'confirm' });
  return { draft: next, reply: `${lead}\n${summaryText(next, e)}`, event: 'asked' };
};

/** The customer wants another item and the assistant knows which: ask how many (or use a number they already gave). */
function beginAdd(d: Draft, t: string, item: ItemRef, e: FlowEnv): FlowResult {
  if (linesOf(d).length >= MAX_LINES && !linesOf(d).some((l) => l.productId === item.productId)) return backToSummary(d, e, `That is the most I can take in one order (${MAX_LINES} items), so the owner can add the rest.`);
  if (item.unitPrice === null) return backToSummary(d, e, `I can’t add the ${item.title} myself, so the owner will help with that one 🙏`);
  if (item.soldOut || item.stock === 0) return backToSummary(d, e, `Sorry, the ${item.title} is sold out right now 🙏`);
  const next: Draft = { ...d, step: 'qty', strikes: 0, adding: { productId: item.productId, title: item.title, unitPrice: item.unitPrice, stock: item.stock } };
  const q = parseQty(t);
  if (q !== null) return finishAdd(next, q, e);
  return { draft: next, reply: `Sure! *${item.title}* is ${money(item.unitPrice, e)}.${item.stock !== null && item.stock > 0 && item.stock <= 5 ? ` (only ${item.stock} left)` : ''}\nHow many would you like? Send a number, or *no* to leave it out.`, event: 'asked' };
}

/** A quantity for the item being added: merge with the same item if it is already in the order, respect stock, go back to the summary. */
function finishAdd(d: Draft, q: number, e: FlowEnv): FlowResult {
  const a = d.adding!;
  const lines = linesOf(d);
  const have = lines.find((l) => l.productId === a.productId);
  const room = a.stock === null ? Infinity : a.stock - (have?.qty ?? 0);
  if (room <= 0) return backToSummary(d, e, `All ${a.stock} of the ${a.title} are already in your order.`);
  if (q > room) return { draft: { ...d, strikes: 0 }, reply: `Sorry, only ${room} more ${room === 1 ? 'is' : 'are'} left. Reply with ${room} or less, or *no* to leave it out.`, event: 'asked' };
  const merged = have ? lines.map((l) => (l === have ? { ...l, qty: l.qty + q } : l)) : [...lines, { ...a, qty: q }];
  const next = rebuild(d, merged, { step: 'confirm' });
  return { draft: next, reply: `Added ${q} × ${a.title}.\n${summaryText(next, e)}`, event: 'asked' };
}

/**
 * One customer message in, the next step out. `item` is the product the message names (only when it was named in THIS message,
 * not remembered from earlier), which is what lets "add the blender" or just "the blender" put a second item in the order.
 */
export function advanceDraft(d: Draft, text: string, e: FlowEnv, item: ItemRef | null = null): FlowResult {
  const t = text.trim();

  // Choosing another item to add: "no" here means "keep what I have", not "cancel everything".
  if (d.step === 'additem') {
    if (isNoMore(t)) return backToSummary(d, e, 'Okay 👍');
    if (isCancelWord(t)) return { draft: null, reply: 'No problem, I’ve cancelled that. Message me anytime 😊', event: 'cancelled' };
    if (item) return beginAdd(d, t, item, e);
    const strikes = d.strikes + 1;
    if (strikes >= 2) return backToSummary(d, e, 'I couldn’t find that one 🙏 Let’s confirm what we have, and the owner can add the rest.');
    return { draft: { ...d, strikes }, reply: 'I couldn’t find that item. Send its name as in my post, or *no* to keep your order as it is.', event: 'asked' };
  }
  // How many of the extra item: leaving it out goes back to the summary.
  if (d.step === 'qty' && d.adding) {
    if (isNoMore(t) || isCancelWord(t)) return backToSummary(d, e, 'No problem, I left that one out.');
    const q = parseQty(t);
    if (q === null) {
      if (d.strikes + 1 >= 2) return backToSummary(d, e, 'I couldn’t understand the quantity, so I left that one out. The owner can add it.');
      return { draft: { ...d, strikes: d.strikes + 1 }, reply: 'Please send just a number, like *2*, or *no* to leave it out.', event: 'asked' };
    }
    return finishAdd(d, q, e);
  }

  if (isCancelWord(t)) return { draft: null, reply: 'No problem, I’ve cancelled that. Message me anytime 😊', event: 'cancelled' };
  const ok = (next: Draft, reply: string): FlowResult => ({ draft: { ...next, strikes: 0 }, reply, event: 'asked' });

  switch (d.step) {
    case 'qty': {
      const q = parseQty(t);
      if (q === null) return unusable(d, 'Please send just a number, like *2*, or *cancel*.');
      if (d.stock !== null && q > d.stock) return { draft: { ...d, strikes: 0 }, reply: `Sorry, only ${d.stock} ${d.stock === 1 ? 'is' : 'are'} left. Reply with ${d.stock} or less, or *cancel*.`, event: 'asked' };
      // an order that already has a name and address (a line was re-asked after a stock shortage) goes straight back to the summary
      if (d.name && d.address) { const next = rebuild(d, [{ ...linesOf(d)[0], qty: q }, ...(d.extra ?? [])], { step: 'confirm' }); return ok(next, summaryText(next, e)); }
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
      const inOrder = item ? linesOf(d).some((l) => l.productId === item.productId) : false;
      if (item && (wantsAdd(t) || !inOrder)) return beginAdd(d, t, item, e);
      if (wantsAdd(t)) {
        if (linesOf(d).length >= MAX_LINES) return unusable(d, `That is the most I can take in one order (${MAX_LINES} items). Reply *yes* to confirm, or *cancel*.`);
        return { draft: { ...d, step: 'additem', strikes: 0 }, reply: 'Which item would you like to add? Send its name, or *no* to keep your order as it is.', event: 'asked' };
      }
      return unusable(d, `${summaryText(d, e)}`);
    }
  }
}

/**
 * Someone else took stock while the customer was confirming: `productId` has only `available` left.
 * Returns the draft to continue with, or null when nothing is left to order.
 */
export function shortage(d: Draft, productId: string, available: number, e: FlowEnv): FlowResult | null {
  const lines = linesOf(d);
  const bad = lines.find((l) => l.productId === productId);
  if (!bad) return null;
  const rest = lines.filter((l) => l !== bad);
  if (available > 0) {
    if (rest.length === 0) return { draft: { ...d, step: 'qty', stock: available, strikes: 0 }, reply: `Sorry, only ${available} ${available === 1 ? 'is' : 'are'} left now. Reply with ${available} or less, or *cancel*.`, event: 'asked' };
    const next = rebuild(d, rest, { step: 'qty', adding: { productId: bad.productId, title: bad.title, unitPrice: bad.unitPrice, stock: bad.productId === productId ? available : bad.stock } });
    return { draft: next, reply: `Sorry, only ${available} of the ${bad.title} ${available === 1 ? 'is' : 'are'} left now. Reply with ${available} or less, or *no* to leave it out.`, event: 'asked' };
  }
  if (rest.length === 0) return null;
  const next = rebuild(d, rest, { step: 'confirm' });
  return { draft: next, reply: `Sorry, the ${bad.title} just sold out 🙏 Here is your order without it:\n${summaryText(next, e)}`, event: 'asked' };
}
