import type { TenantContext } from './tenantContext.js';

/**
 * Which groups look like vendors? Counts priced photo posts seen in groups that are not (yet) sources,
 * so the picker can say "📦 12 priced posts seen" next to a group. Counters only: no message content is kept.
 */

interface Hint { n: number; lastAt: number }
const pending = new WeakMap<TenantContext, Map<string, Hint>>();
const store = (ctx: TenantContext) => ctx.store('group_hints');

export function noteHint(ctx: TenantContext, chatId: string, now = Date.now()): void {
  let m = pending.get(ctx);
  if (!m) pending.set(ctx, (m = new Map()));
  if (m.size > 500 && !m.has(chatId)) return; // bounded
  const cur = m.get(chatId) ?? { n: 0, lastAt: 0 };
  m.set(chatId, { n: cur.n + 1, lastAt: now });
}

/** Write the counts gathered since the last flush (cheap: a few writes every couple of minutes). */
export async function flushHints(ctx: TenantContext): Promise<void> {
  const m = pending.get(ctx);
  if (!m || m.size === 0) return;
  const batch = [...m.entries()];
  m.clear();
  for (const [chatId, h] of batch) {
    await store(ctx).mutate(chatId, (cur: Hint | null) => ({ n: Math.min(999, (cur?.n ?? 0) + h.n), lastAt: h.lastAt }));
  }
}

export async function getHints(ctx: TenantContext): Promise<Map<string, Hint>> {
  const out = new Map<string, Hint>(Object.entries((await store(ctx).getAll()) as Record<string, Hint>));
  for (const [chatId, h] of pending.get(ctx) ?? []) {
    const cur = out.get(chatId);
    out.set(chatId, { n: Math.min(999, (cur?.n ?? 0) + h.n), lastAt: h.lastAt });
  }
  return out;
}
