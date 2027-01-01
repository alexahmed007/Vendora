import { prepareLogo } from './imageTools.js';
import type { TenantContext } from './tenantContext.js';

/**
 * The reseller's logo, kept per tenant in its own small table (`assets`) instead of the settings row, so menus
 * and posting checks do not carry image bytes around. Prepared (PNG, max 512×512) when saved; applied to photos
 * at posting time. The table is in TENANT_NAMESPACES, so deleting a customer deletes the logo too.
 */
export interface StoredLogo {
  /** PNG bytes as base64. */
  data: string;
  mimetype: 'image/png';
  width: number;
  height: number;
  bytes: number;
  addedAt: number;
}

const store = (ctx: TenantContext) => ctx.store('assets');

export async function saveLogo(ctx: TenantContext, image: Buffer): Promise<StoredLogo> {
  const p = await prepareLogo(image);
  const rec: StoredLogo = { data: p.bytes.toString('base64'), mimetype: 'image/png', width: p.width, height: p.height, bytes: p.bytes.length, addedAt: Date.now() };
  await store(ctx).set('logo', rec);
  return rec;
}

export async function getLogo(ctx: TenantContext): Promise<StoredLogo | null> {
  return ((await store(ctx).get('logo')) as StoredLogo | null) ?? null;
}

export async function removeLogo(ctx: TenantContext): Promise<boolean> {
  const had = await store(ctx).has('logo');
  await store(ctx).del('logo');
  return had;
}

/** The logo as PNG bytes, or null when none is saved. Loaded only when a watermarked post is about to go out. */
export async function logoBuffer(ctx: TenantContext): Promise<Buffer | null> {
  const rec = await getLogo(ctx);
  return rec?.data ? Buffer.from(rec.data, 'base64') : null;
}
