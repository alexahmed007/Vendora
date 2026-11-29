import { cleanJid, ownIdsOf } from './jid.js';
import type { TenantContext } from './tenantContext.js';

/** A WhatsApp group the reseller belongs to, with only the facts the picker needs. */
export interface GroupInfo {
  id: string;
  name: string;
  /** Only admins can send (how most wholesale vendors run their groups). */
  locked: boolean;
  size: number;
  /** True when the reseller is an admin of it. */
  iAmAdmin: boolean;
  /** Locked and the reseller isn't an admin: almost certainly a vendor's group. */
  likelyVendor: boolean;
  /** Locked and the reseller isn't an admin: the reseller cannot post there. */
  cannotPost: boolean;
}

const cache = new WeakMap<TenantContext, { at: number; groups: GroupInfo[] }>();

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });

/**
 * Every group the reseller is in, so they can pick vendor groups from a list instead of typing a
 * command inside a group (vendors lock their groups, so typing there is impossible).
 * Member lists are dropped immediately; only small facts are kept, cached for 5 minutes.
 */
export async function listMyGroups(ctx: TenantContext, opts: { refresh?: boolean; timeoutMs?: number; ttlMs?: number } = {}): Promise<GroupInfo[]> {
  const hit = cache.get(ctx);
  if (hit && !opts.refresh && Date.now() - hit.at < (opts.ttlMs ?? 5 * 60_000)) return hit.groups;

  const sock = ctx.getSock();
  const raw: Record<string, any> = await withTimeout(sock.groupFetchAllParticipating(), opts.timeoutMs ?? 25_000);
  const own = ownIdsOf(sock);

  const groups: GroupInfo[] = Object.values(raw).map((g: any) => {
    const parts: any[] = g.participants ?? [];
    const me = parts.find((p) => [p.id, p.lid, p.phoneNumber].some((j) => j && own.includes(cleanJid(j))));
    const iAmAdmin = Boolean(me?.admin);
    const locked = Boolean(g.announce);
    return {
      id: g.id,
      name: (g.subject || g.id).trim(),
      locked,
      size: Number(g.size ?? parts.length) || parts.length,
      iAmAdmin,
      likelyVendor: locked && !iAmAdmin,
      cannotPost: locked && !iAmAdmin,
    };
  });
  cache.set(ctx, { at: Date.now(), groups });
  return groups;
}

export function invalidateGroups(ctx: TenantContext): void {
  cache.delete(ctx);
}

/** Case-insensitive "contains" match on the group name. */
export const matchGroups = (groups: GroupInfo[], text: string): GroupInfo[] => {
  const q = text.trim().toLowerCase();
  return q ? groups.filter((g) => g.name.toLowerCase().includes(q)) : groups;
};
