/**
 * Does a first message sound like someone asking a shop something? Used so the assistant doesn't answer
 * friends and family ("Tried calling you back", "Good morning dear") on the owner's personal number.
 * Deliberately about SHOPPING words, not generic ones like "want", "need", "where" or "send me".
 * (Messages that name one of the shop's items are also accepted elsewhere, by the item search.)
 */
const SHOP_TALK = new RegExp(
  [
    // price
    String.raw`\bpric(?:e|es|ing)\b`, String.raw`\bh(?:o)?w\s*much\b`, String.raw`\bhwmuch\b`, String.raw`\bcost(?:s)?\b`, String.raw`\blast\s*price\b`, String.raw`\bdiscount\b`, String.raw`\bnegotiable\b`, String.raw`\bwetin\b`,
    String.raw`[₦#]\s*\d`, String.raw`\bnaira\b`, String.raw`\bngn\b`, String.raw`\b\d{2,4}\s?k\b`,
    // stock / having things
    String.raw`\bavailab\w*`, String.raw`\bin\s*stock\b`, String.raw`\bstock\b`, String.raw`\bdo\s*(?:you|u|una)\s*(?:have|sell|get|stock|deliver)\b`, String.raw`\b(?:you|u|una)\s*(?:get|sell)\b`, String.raw`\bhave\s*you\s*got\b`, String.raw`\bwhat\s*do\s*(?:you|u)\s*(?:sell|have)\b`,
    // buying / paying / delivery
    String.raw`\b(?:order|orders|ordering)\b`, String.raw`\b(?:buy|buying|purchase)\b`, String.raw`\bi\s*(?:want|wan)\s*(?:to\s*)?(?:buy|order|get|take)\b`, String.raw`\bi(?:'|’)?ll\s*take\b`, String.raw`\bi\s*will\s*take\b`, String.raw`\binterested\b`,
    String.raw`\bpayment\b`, String.raw`\bpay\s*(?:on|upon)\s*delivery\b`, String.raw`\b(?:how|where)\s*(?:do|can|to)\s*(?:i|we)?\s*pay\b`, String.raw`\b(?:want|wan|ready)\s*to\s*pay\b`, String.raw`\baccount\s*(?:number|no|details)\b`, String.raw`\bbank\s*details\b`, String.raw`\binstall?ment\b`,
    String.raw`\bdeliver\w*`, String.raw`\bshipping\b`, String.raw`\bwaybill\b`, String.raw`\bdispatch\b`, String.raw`\bpick\s*-?up\b`, String.raw`\blocation\b`, String.raw`\byour\s*(?:shop|store|office)\b`,
    // about an item
    String.raw`\bwarranty\b`, String.raw`\bdefect\w*`, String.raw`\boriginal\b`, String.raw`\bbrand\s*new\b`, String.raw`\bfairly\s*used\b`, String.raw`\btokunbo\b`, String.raw`\b(?:uk|us)\s*used\b`, String.raw`\bcolou?rs?\b`, String.raw`\bsizes?\b`, String.raw`\bspecs?\b`, String.raw`\bspecification\w*`, String.raw`\bhow\s*many\b`,
    // coming from an ad
    String.raw`\bsaw\s*(?:your|ur|this|the)\b`, String.raw`\b(?:your|ur)\s*(?:post|ad|advert|status|flyer|catalog(?:ue)?)\b`, String.raw`\bcatalog(?:ue)?\b`,
    // asking for the owner
    String.raw`\b(?:the\s*)?owner\b`, String.raw`\bmanager\b`,
  ].join('|'),
  'iu',
);

export const looksLikeShopTalk = (text: string): boolean => SHOP_TALK.test(text);
