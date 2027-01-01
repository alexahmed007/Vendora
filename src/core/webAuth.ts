import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { createStore } from '../store/pluginStore.js';

/**
 * Login for the web dashboard, without passwords. The bot sends a short one-time code to the
 * owner's own WhatsApp chat (`.web`). Typing the code on the web page gives a bearer session
 * token. Codes and tokens are stored as SHA-256 hashes, so the database never holds a usable one.
 * These are platform tables in the `core` namespace (not per-tenant tables); deleting a customer
 * removes their code and sessions through clearWebAuth().
 */

export const CODE_TTL_MS = 10 * 60_000;
export const SESSION_TTL_MS = 12 * 60 * 60_000;

interface CodeRecord { tenant: string; admin: boolean; hash: string; createdAt: number; expiresAt: number }
interface SessionRecord { tenant: string; admin: boolean; createdAt: number; expiresAt: number }

const codes = createStore('core').table!('web_codes');          // keyed by tenant id: one active code per tenant
const sessions = createStore('core').table!('web_sessions');    // keyed by sha256(token)

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

// No 0/O, 1/I: the code may be copied from a WhatsApp font that makes them look alike.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newCode(): string {
  let s = '';
  for (let i = 0; i < 8; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** How a person may type the code: any case, with or without the dash or spaces. */
export const normalizeCode = (input: string): string => (input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const same = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** A fresh one-time code for this tenant. Any older code for the same tenant stops working. */
export async function createLoginCode(tenant: string, admin: boolean, now = Date.now()): Promise<{ code: string; expiresAt: number }> {
  const code = newCode();
  const expiresAt = now + CODE_TTL_MS;
  const rec: CodeRecord = { tenant, admin, hash: sha(normalizeCode(code)), createdAt: now, expiresAt };
  await codes.set(tenant, rec);
  return { code, expiresAt };
}

export interface WebLogin { token: string; tenant: string; admin: boolean; expiresAt: number }

/** Check a code and turn it into a session token. A code works once. */
export async function loginWithCode(input: string, now = Date.now()): Promise<WebLogin | null> {
  const wanted = normalizeCode(input);
  if (wanted.length !== 8) return null;
  const all = (await codes.getAll()) as Record<string, CodeRecord>;
  for (const [key, rec] of Object.entries(all)) {
    if (rec.expiresAt <= now) {
      await codes.del(key).catch(() => undefined);
      continue;
    }
    if (!same(sha(wanted), rec.hash)) continue;
    await codes.del(key);                                        // one use: a second try with the same code fails
    const token = randomBytes(32).toString('hex');
    const expiresAt = now + SESSION_TTL_MS;
    const session: SessionRecord = { tenant: rec.tenant, admin: rec.admin, createdAt: now, expiresAt };
    await sessions.set(sha(token), session);
    return { token, tenant: rec.tenant, admin: rec.admin, expiresAt };
  }
  return null;
}

/** Who is behind this bearer token, if the token is real and not expired. */
export async function verifyToken(token: string, now = Date.now()): Promise<{ tenant: string; admin: boolean } | null> {
  if (!/^[0-9a-f]{64}$/.test(token || '')) return null;
  const key = sha(token);
  const rec = ((await sessions.get(key)) as SessionRecord | null) ?? null;
  if (!rec) return null;
  if (rec.expiresAt <= now) {
    await sessions.del(key).catch(() => undefined);
    return null;
  }
  return { tenant: rec.tenant, admin: rec.admin };
}

/** Delete a customer: drop their login code and every web session they hold. */
export async function clearWebAuth(tenant: string): Promise<number> {
  let removed = 0;
  if (await codes.has(tenant)) { await codes.del(tenant); removed++; }
  const all = (await sessions.getAll()) as Record<string, SessionRecord>;
  for (const [key, rec] of Object.entries(all)) {
    if (rec.tenant === tenant) { await sessions.del(key); removed++; }
  }
  return removed;
}

/** Tests only: delete every code and session. */
export async function resetWebAuth(): Promise<void> {
  for (const key of Object.keys(await codes.getAll())) await codes.del(key);
  for (const key of Object.keys(await sessions.getAll())) await sessions.del(key);
}
