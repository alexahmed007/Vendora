import { config } from '../config.js';
import { isControlTenant } from '../core/billing.js';
import { definePlugin } from '../core/plugin.js';
import { CODE_TTL_MS, SESSION_TTL_MS, createLoginCode } from '../core/webAuth.js';

/**
 * `.web`: gives the owner a one-time code for the web dashboard, in their own chat.
 * The code is short-lived and works once; the admin (control tenant) gets the admin
 * views on the same dashboard (customers list, problems list).
 */
export default definePlugin({
  name: 'web',
  priority: 15,
  commands: [
    {
      name: 'web',
      description: 'Get a login code for the web dashboard',
      cooldownMs: 3_000,
      run: async (c) => {
        if (!config.webDashboard) {
          await c.replyPrivate(`🌐 The web dashboard is switched off on this server (WEB_DASHBOARD=off).`);
          return;
        }
        const admin = isControlTenant(c.ctx.tenant);
        const { code } = await createLoginCode(c.ctx.id, admin);
        const where = config.publicUrl ? `${config.publicUrl}/dashboard` : 'your bot’s web address, path /dashboard';
        const mins = Math.round(CODE_TTL_MS / 60_000);
        const hours = Math.round(SESSION_TTL_MS / 3_600_000);
        await c.replyPrivate([
          `🌐 *Web dashboard*${admin ? ' (admin)' : ''}`,
          `Open: ${where}`,
          `Enter this code: *${code}*`,
          `It works once and expires in ${mins} minutes. The login lasts ${hours} hours.`,
          `If you did not ask for this, ignore it: the code does nothing without the page link.`,
        ].join('\n'));
      },
    },
  ],
});
