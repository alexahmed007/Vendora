import { addSubscriber, broadcastTick, isSubscribeRequest, isSubscribed, isUnsubscribe, pruneBroadcasts, recoverStaleBroadcasts, removeSubscriber } from '../core/broadcast.js';
import { cleanJid } from '../core/jid.js';
import { clearOrderDrafts } from '../core/orderChat.js';
import { definePlugin } from '../core/plugin.js';
import { formatReport, gatherReport, maybeSendSummary, type ReportKind } from '../core/reports.js';
import { getSettings } from '../core/settings.js';
import { appCtxFrom, runApp } from '../ui/appUi.js';
import { businessScreens } from '../ui/businessScreens.js';

/**
 * Orders, reports and the broadcast list. The order conversation itself lives in the AI care engine
 * (src/core/aicare.ts); this plugin adds the owner's commands, the evening summary, the slow broadcast
 * sender, and "subscribe" / "STOP" for customers.
 */
export default definePlugin({
  name: 'business',
  priority: 35,

  async onMessage(m) {
    if (m.isGroup || m.fromMe || m.isStatus || m.isOwner || !m.text) return;
    const text = m.text.trim();
    const ctx = m.ctx;
    const reply = (t: string) => ctx.getSock().sendMessage(m.chatId, { text: t }).catch(() => undefined);

    // Opting out is always honoured, even when broadcasts are switched off.
    if (isUnsubscribe(text)) {
      if (!(await isSubscribed(ctx, m.chatId))) return; // "stop" to something else: not ours
      await removeSubscriber(ctx, m.chatId);
      clearOrderDrafts(ctx, m.chatId); // "stop" in the middle of an order: don't leave a draft that later asks for an address
      await reply('You’ve been unsubscribed and won’t get any more updates. Reply *SUBSCRIBE* anytime to join again. 🙏');
      return true;
    }
    if (isSubscribeRequest(text)) {
      if (!(await getSettings(ctx)).broadcastEnabled) return;
      const pn = m.senderPn?.endsWith('@s.whatsapp.net') ? cleanJid(m.senderPn) : null;
      const added = await addSubscriber(ctx, m.chatId, m.pushName, pn);
      await reply(added ? '✅ You’re on the list! I’ll message you about new arrivals now and then. Reply *STOP* anytime to unsubscribe.' : 'You’re already on the list 😊 Reply *STOP* anytime to unsubscribe.');
      return true;
    }
  },

  async onTenantStart(ctx) {
    const n = await recoverStaleBroadcasts(ctx);
    if (n > 0) ctx.log.warn(`${n} broadcast message(s) were interrupted by a restart and are marked failed (not re-sent)`);
  },

  schedules: [
    { name: 'summary', everyMs: 10 * 60_000, run: async (ctx) => void (await maybeSendSummary(ctx)) },
    { name: 'broadcast', everyMs: 5_000, run: async (ctx) => void (await broadcastTick(ctx)) },
    { name: 'prune', everyMs: 6 * 60 * 60_000, runWhenOffline: true, run: async (ctx) => void (await pruneBroadcasts(ctx)) },
  ],

  commands: [
    {
      name: 'orders',
      description: 'Open your orders',
      cooldownMs: 1_000,
      interactive: true,
      run: async (c) => {
        const app = appCtxFrom(c);
        if (!c.isOwnChat) { app.chatId = c.ownChatId; app.message = undefined; }
        await runApp(app, businessScreens, 'orders', { startParams: { tab: 'open', page: 0 } });
      },
    },
    {
      name: 'report',
      description: 'Shop summary: .report [today|week]',
      cooldownMs: 1_000,
      run: async (c) => {
        const kind: ReportKind = /^w/i.test(c.args[0] ?? '') ? 'week' : 'today';
        const s = await getSettings(c.ctx);
        await c.replyPrivate(formatReport(await gatherReport(c.ctx, kind), { brand: s.brandName, symbol: s.currencySymbol }));
      },
    },
  ],
});
