import { TtlCache } from './ttlCache.js';
import type { TenantContext } from './tenantContext.js';

/** A wholesale vendor the reseller pulls items from: a WhatsApp group, or (kind 'person') one person's Status posts and direct messages. */
export interface VendorSource {
  chatId: string;
  name: string;
  /** Overrides the reseller's default markup for this vendor (null = use the default). */
  markupPercent: number | null;
  enabled: boolean;
  addedAt: number;
  /** Watermarks / slogans to strip from this vendor's captions. */
  stripPhrases: string[];
  /** Trusted vendor: new items with a confident price are approved and queued without asking (still within the posting limits). */
  autoApprove?: boolean;
  /** 'person' = read this one phone number's Status and direct messages. Absent = a group. */
  kind?: 'group' | 'person';
  /** For a person: the phone number, digits only, country code first. */
  phone?: string;
}

/** The key a person-vendor is stored under (a group is stored under its own chat id). */
export const personKey = (phone: string): string => `p:${phone}`;

/** Digits only with the country code first (8 to 15 digits, never a leading 0); null when it can't be a phone number. */
export function normalizePhone(raw: string): string | null {
  const d = raw.replace(/[\s()+-]/g, '');
  return /^[1-9]\d{7,14}$/.test(d) ? d : null;
}

// Read on every group message, so keep a short per-tenant cache in front of the store.
const caches = new WeakMap<TenantContext, TtlCache<VendorSource | null>>();
const cacheOf = (ctx: TenantContext) => {
  let c = caches.get(ctx);
  if (!c) caches.set(ctx, (c = new TtlCache<VendorSource | null>(30_000, 500)));
  return c;
};

const store = (ctx: TenantContext) => ctx.store('vendors');

export async function getVendor(ctx: TenantContext, chatId: string): Promise<VendorSource | null> {
  const cache = cacheOf(ctx);
  const hit = cache.get(chatId);
  if (hit !== undefined) return hit;
  const v = ((await store(ctx).get(chatId)) as VendorSource | null) ?? null;
  cache.set(chatId, v);
  return v;
}

export async function listVendors(ctx: TenantContext): Promise<VendorSource[]> {
  const all = await store(ctx).getAll();
  return (Object.values(all) as VendorSource[]).sort((a, b) => a.name.localeCompare(b.name));
}

export async function saveVendor(ctx: TenantContext, v: VendorSource): Promise<void> {
  await store(ctx).set(v.chatId, v);
  cacheOf(ctx).delete(v.chatId);
}

export async function addVendor(ctx: TenantContext, chatId: string, name: string): Promise<VendorSource> {
  const existing = await getVendor(ctx, chatId);
  if (existing) {
    const updated = { ...existing, name: name || existing.name, enabled: true };
    await saveVendor(ctx, updated);
    return updated;
  }
  const v: VendorSource = { chatId, name: name || chatId, markupPercent: null, enabled: true, addedAt: Date.now(), stripPhrases: [] };
  await saveVendor(ctx, v);
  return v;
}

/** Add (or switch back on) a vendor who posts to their Status or messages you directly. */
export async function addPerson(ctx: TenantContext, phone: string, name: string): Promise<VendorSource> {
  const v = await addVendor(ctx, personKey(phone), name || `+${phone}`);
  const person: VendorSource = { ...v, kind: 'person', phone };
  await saveVendor(ctx, person);
  return person;
}

export async function removeVendor(ctx: TenantContext, chatId: string): Promise<boolean> {
  const had = await store(ctx).has(chatId);
  await store(ctx).del(chatId);
  cacheOf(ctx).delete(chatId);
  return had;
}
