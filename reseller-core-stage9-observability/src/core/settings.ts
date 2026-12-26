import type { TenantContext } from './tenantContext.js';

/** Per-reseller settings that the pricing, caption and AI features read. Edited from the dashboard. */
import type { Tier } from '../lib/pricingEngine.js';

export interface TenantSettings {
  /** Shown on the dashboard and used when rewriting vendor captions. */
  brandName: string;
  /** The reseller's own contact line, which replaces the vendor's number in captions. */
  contactLine: string;
  /** Default markup applied to vendor prices, in percent. */
  markupPercent: number;
  /** Markup by price band (e.g. +30% up to ₦7,000 ... +21% above ₦19,000). When set it replaces the flat markup; a vendor's own markup still wins. */
  priceTiers: Tier[];
  /** Round selling prices up to a multiple of this (0 = off). */
  roundingStep: number;
  /** Used when a vendor wrote a bare number with no currency. */
  currencySymbol: string;

  // ── posting ──
  /** Master switch ("kill switch"): off means nothing is sent, ever. */
  postingEnabled: boolean;
  /** Also post each item to the reseller's WhatsApp status. */
  postToStatus: boolean;
  /** Most posts per day once the account has warmed up. */
  dailyCap: number;
  /** Random pause between two posts, in seconds. */
  gapMinSec: number;
  gapMaxSec: number;
  /** No posting between these local hours (start === end disables). */
  quietStart: number;
  quietEnd: number;

  /** Most items waiting to be posted (approved or queued) before auto-approve stops adding more, so a big dump from a trusted vendor cannot go stale in a long queue. */
  autoApproveMaxPending: number;
  /** Your own lines before and after every caption. Placeholders: {price} {brand} {contact}. Empty = none. */
  captionHeader: string;
  captionFooter: string;

  /** Put the reseller's saved logo (Settings → Logo watermark) on every photo posted. Off = photos go out untouched. */
  watermarkEnabled: boolean;

  /** Also read vendors' Status posts and direct messages (only from people you add by number). Off by default. */
  intakeStatusDm: boolean;

  // ── AI customer care ──
  /** off: never replies · away: steps in when you don't answer (or you're closed) · always: answers every customer */
  aiMode: 'off' | 'away' | 'always';
  /** Answer customers who reply to your posts inside your groups. */
  aiReplyInGroups: boolean;
  /** Answer customers who reply to your status. */
  aiReplyToStatus: boolean;
  /** In "away" mode: how long to wait for you to answer first. */
  aiAwayDelaySec: number;
  /** After you type in a chat, the assistant stays quiet there for this many minutes. */
  aiOwnerQuietMin: number;
  /** Most AI replies per day. */
  aiDailyCap: number;
  /** Business hours (local). Outside them, "away" mode answers at once. Equal = always open. */
  hoursStart: number;
  hoursEnd: number;
  /** Delivery, payment, location, returns: the ONLY facts the assistant may quote besides your items. */
  shopInfo: string;
  /** Extra tone notes, e.g. "Use light Pidgin when the customer does." */
  aiInstructions: string;

  /** Who the assistant starts a conversation with in private chats: 'shop' = only people asking about the shop (an item, a price, delivery...), 'everyone' = anyone who writes. */
  aiAudience: 'shop' | 'everyone';

  // ── orders ──
  /** Let the assistant take orders in private chats (quantity, name, address, confirmation). */
  aiTakeOrders: boolean;
  /** Added to every delivered order (0 = free / not charged). */
  deliveryFee: number;
  /** Bank details sent to the customer once an order is confirmed. Empty = you send them yourself. */
  paymentInfo: string;
  /** Message the customer when you mark an order paid or delivered. */
  orderUpdates: boolean;

  // ── reports and broadcast ──
  summaryEnabled: boolean;
  /** Local hour (0-23) after which the daily summary is sent. */
  summaryHour: number;
  /** Customers who opted in can receive "new arrivals" broadcasts. */
  broadcastEnabled: boolean;
  /** Most broadcast messages per day once the account has warmed up. */
  broadcastDailyCap: number;
}

export const DEFAULT_SETTINGS: TenantSettings = {
  brandName: '',
  contactLine: '',
  markupPercent: 0,
  priceTiers: [],
  roundingStep: 100,
  currencySymbol: '₦',
  postingEnabled: true,
  postToStatus: false,
  dailyCap: 40,
  gapMinSec: 45,
  gapMaxSec: 120,
  quietStart: 23,
  quietEnd: 6,
  autoApproveMaxPending: 30,
  intakeStatusDm: false,
  captionHeader: '',
  captionFooter: '',
  watermarkEnabled: false,
  aiMode: 'off',
  aiReplyInGroups: true,
  aiReplyToStatus: true,
  aiAwayDelaySec: 90,
  aiOwnerQuietMin: 30,
  aiDailyCap: 150,
  hoursStart: 8,
  hoursEnd: 21,
  shopInfo: '',
  aiInstructions: '',
  aiAudience: 'shop',
  aiTakeOrders: true,
  deliveryFee: 0,
  paymentInfo: '',
  orderUpdates: true,
  summaryEnabled: true,
  summaryHour: 20,
  broadcastEnabled: false,
  broadcastDailyCap: 50,
};

export async function getSettings(ctx: TenantContext): Promise<TenantSettings> {
  const saved = await ctx.store('settings').get('main');
  return { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
}

export async function updateSettings(ctx: TenantContext, patch: Partial<TenantSettings>): Promise<void> {
  await ctx.store('settings').patch('main', patch);
}
