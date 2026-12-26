import { addTarget, getTarget } from '../core/targets.js';
import { addVendor, getVendor } from '../core/vendors.js';
import { getHints } from '../core/groupHints.js';
import { invalidateGroups, listMyGroups, matchGroups, type GroupInfo } from '../core/groups.js';
import type { CommandContext } from '../core/plugin.js';
import type { TenantContext } from '../core/tenantContext.js';
import { appCtxFrom, askText, replace, runApp, stay, type ScreenMap } from './appUi.js';

/**
 * Pick groups from the reseller's own list. Vendors lock their groups (only admins can post), so
 * the reseller can never type ".source add" inside them; this is the way in.
 */
export interface PickParams {
  mode: 'source' | 'target';
  page: number;
  /** Name filter. */
  q: string;
}

const PAGE = 7;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export const groupScreens: ScreenMap = {
  pickgroups: {
    async view({ ctx }, p: PickParams) {
      let groups: GroupInfo[];
      try {
        groups = await listMyGroups(ctx);
      } catch (e) {
        return { title: 'Your groups', text: `I couldn’t load your groups right now (${(e as Error).message}). Go back and try again in a moment.`, options: [] };
      }
      const [hints, vendors, targets] = await Promise.all([getHints(ctx), Promise.all(groups.map((g) => getVendor(ctx, g.id))), Promise.all(groups.map((g) => getTarget(ctx, g.id)))]);
      const isVendor = new Set(groups.filter((_, i) => vendors[i]).map((g) => g.id));
      const isTarget = new Set(groups.filter((_, i) => targets[i]).map((g) => g.id));

      const filtered = matchGroups(groups, p.q);
      // Vendors first when adding sources (locked groups, then the ones that show priced posts); the reverse for posting groups.
      const rank = (g: GroupInfo) => (p.mode === 'source' ? Number(!g.likelyVendor) : Number(g.cannotPost));
      filtered.sort((a, b) => rank(a) - rank(b) || (hints.get(b.id)?.n ?? 0) - (hints.get(a.id)?.n ?? 0) || a.name.localeCompare(b.name));

      const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
      const page = Math.min(Math.max(0, p.page), pages - 1);
      const options = filtered.slice(page * PAGE, page * PAGE + PAGE).map((g) => {
        const done = p.mode === 'source' ? isVendor.has(g.id) : isTarget.has(g.id);
        const h = hints.get(g.id);
        const bits = [
          `${g.size} members`,
          g.locked ? (g.iAmAdmin ? 'only admins post (you are one)' : 'only admins post') : '',
          done ? '✅ already added' : p.mode === 'source' && isTarget.has(g.id) ? 'one of your posting groups' : p.mode === 'target' && isVendor.has(g.id) ? 'a vendor source' : '',
          p.mode === 'source' && h && h.n > 0 ? `📦 ${h.n} priced post${h.n === 1 ? '' : 's'} seen` : '',
        ].filter(Boolean);
        return { label: `${g.locked ? '🔒 ' : ''}${cut(g.name, 28)}${done ? ' ✅' : ''}`, value: `g:${g.id}`, description: bits.join(' · ') };
      });
      if (page > 0) options.push({ label: '⬅️ Previous page', value: `page:${page - 1}`, description: '' });
      if (page < pages - 1) options.push({ label: '➡️ Next page', value: `page:${page + 1}`, description: '' });
      options.push({ label: '🔎 Search by name', value: 'search', description: p.q ? `now showing “${cut(p.q, 20)}”` : '' });
      if (p.q) options.push({ label: '✖️ Clear search', value: 'clear', description: '' });
      options.push({ label: '🔄 Reload my groups', value: 'reload', description: '' });

      const intro =
        p.mode === 'source'
          ? 'Pick the wholesale vendors’ groups you want items from. 🔒 = only admins can post there, which is how most vendors run their groups, so there is nothing to type in them.'
          : 'Pick the groups of YOUR customers to post to. 🔒 groups where only admins can post are skipped unless you are an admin there.';
      return {
        title: p.mode === 'source' ? 'Add vendor groups' : 'Add groups to post to',
        text: `${intro}\n${filtered.length} group${filtered.length === 1 ? '' : 's'}${p.q ? ` matching “${p.q}”` : ''} · page ${page + 1} of ${pages}`,
        options,
      };
    },

    async select(value, app, p: PickParams) {
      const { ctx } = app;
      if (value.startsWith('page:')) return replace('pickgroups', { ...p, page: Number(value.slice(5)) });
      if (value === 'clear') return replace('pickgroups', { ...p, q: '', page: 0 });
      if (value === 'reload') {
        invalidateGroups(ctx);
        return stay('🔄 Reloaded.');
      }
      if (value === 'search') {
        const q = await askText(app, 'Type part of the group’s name to search for:', 60);
        return q === null ? stay('Cancelled.') : replace('pickgroups', { ...p, q, page: 0 });
      }
      if (!value.startsWith('g:')) return stay();

      const id = value.slice(2);
      const g = (await listMyGroups(ctx).catch(() => [] as GroupInfo[])).find((x) => x.id === id);
      if (!g) return stay('That group is no longer in your list. Reload and try again.');

      return stay(await addGroup(ctx, p.mode, g));
    },
  },
};

/** Add one group as a vendor source or a posting group. Returns the message to show the owner. */
export async function addGroup(ctx: TenantContext, mode: 'source' | 'target', g: GroupInfo): Promise<string> {
  if (mode === 'source') {
    if (await getTarget(ctx, g.id)) return `“${g.name}” is one of your posting groups, so it can’t also be a vendor source.`;
    if (await getVendor(ctx, g.id)) return `“${g.name}” is already a vendor source. Manage it under Vendor groups.`;
    await addVendor(ctx, g.id, g.name);
    return `✅ Added “${g.name}”. New posts there will appear under Items.`;
  }
  if (await getVendor(ctx, g.id)) return `“${g.name}” is one of your vendor sources, so I won’t post into it.`;
  if (await getTarget(ctx, g.id)) return `“${g.name}” is already a posting group.`;
  if (g.cannotPost) return `Only admins can post in “${g.name}” and you aren’t one, so I couldn’t post there. Pick a group where you can send messages.`;
  await addTarget(ctx, g.id, g.name);
  return `✅ I’ll post approved items to “${g.name}”.`;
}

/**
 * ".source add <name>" / ".target add <name>" typed anywhere (e.g. in your own chat): a single match is
 * added straight away; otherwise your groups open as a numbered list, filtered by what you typed.
 */
export async function addGroupsByName(c: CommandContext, mode: 'source' | 'target', name: string): Promise<void> {
  let groups: GroupInfo[];
  try {
    groups = await listMyGroups(c.ctx);
  } catch (e) {
    await c.replyPrivate(`I couldn’t load your groups right now (${(e as Error).message}). Try again in a moment.`);
    return;
  }
  const matches = matchGroups(groups, name);
  if (name && matches.length === 0) {
    await c.replyPrivate(`None of your groups has “${name}” in its name. Type *.${mode === 'source' ? 'source' : 'target'} add* on its own to browse your groups.`);
    return;
  }
  if (name && matches.length === 1) {
    await c.replyPrivate(await addGroup(c.ctx, mode, matches[0]));
    return;
  }
  const app = appCtxFrom(c);
  if (!c.isOwnChat) {
    app.chatId = c.ownChatId;
    app.message = undefined;
  }
  await runApp(app, groupScreens, 'pickgroups', { startParams: { mode, page: 0, q: name } });
}
