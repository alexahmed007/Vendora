import type http from 'node:http';
import { config } from '../config.js';
import { isControlTenant } from '../core/billing.js';
import { captionTitle } from '../lib/productTitle.js';
import { countByStatus, listProducts, type ProductStatus } from '../core/catalog.js';
import { recentProblems, problemCounts } from '../core/metrics.js';
import { rssMb } from '../core/memoryGuard.js';
import { listOrders, type Order } from '../core/orders.js';
import { gatherReport } from '../core/reports.js';
import { renderProduct } from '../core/render.js';
import { getSettings } from '../core/settings.js';
import { lowStock } from '../core/stock.js';
import { TenantContext } from '../core/tenantContext.js';
import { listVendors } from '../core/vendors.js';
import { queueSummary } from '../core/publisher.js';
import { getTenant, listTenants } from '../store/tenants.js';
import { DASHBOARD_HTML } from './page.js';
import { loginWithCode, verifyToken } from '../core/webAuth.js';

/**
 * The web dashboard's routes: the page at /dashboard and the JSON API at /api/web/*.
 * No framework and no extra dependency. Every API route needs a bearer token made by
 * `.web` in WhatsApp. An owner sees only their own shop; the control tenant's owner
 * (the platform admin) also sees the customers list and the problems list.
 * Customer phone numbers are never sent to the page.
 */

export interface WebDeps {
  /** Live sessions, for online/running state (pass SessionManager). */
  sessions: { list(): TenantContext[] };
}

const STATUSES: ProductStatus[] = ['new', 'approved', 'queued', 'posted', 'soldout', 'ignored'];
const MAX_ITEMS = 200;
const MAX_ORDERS = 100;

type Json = Record<string, unknown>;

function json(res: http.ServerResponse, status: number, body: Json): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

function html(res: http.ServerResponse, body: string): void {
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    // The page uses inline CSS and JavaScript only; it loads nothing from anywhere else.
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  res.end(body);
}

function readBody(req: http.IncomingMessage, limit = 2048): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      data += chunk.toString('utf8');
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

/** A tenant's context for reading: the live one when its session runs, a read-only one otherwise. */
function ctxFor(deps: WebDeps, tenantId: string, tenant: TenantContext['tenant']): TenantContext {
  return deps.sessions.list().find((c) => c.id === tenantId) ?? new TenantContext(tenant);
}

const round = (n: number): number => Math.round(n * 100) / 100;

async function ownerOverview(ctx: TenantContext): Promise<Json> {
  const [settings, today, week, counts, queue, orders, low] = await Promise.all([
    getSettings(ctx), gatherReport(ctx, 'today'), gatherReport(ctx, 'week'), countByStatus(ctx), queueSummary(ctx), listOrders(ctx), lowStock(ctx),
  ]);
  const open = orders.filter((o) => o.status === 'pending' || o.status === 'paid');
  return {
    today: { kind: 'today', orders: today.orders, revenue: round(today.revenue), posts: today.posts, imported: today.imported, posted: today.posted, aiReplies: today.aiReplies, newLeads: today.newLeads, top: today.top },
    week: { kind: 'week', orders: week.orders, revenue: round(week.revenue), posts: week.posts, imported: week.imported, posted: week.posted, aiReplies: week.aiReplies, newLeads: week.newLeads, top: week.top },
    counts,
    open: { count: open.length, value: round(open.reduce((n, o) => n + o.total, 0)) },
    queue,
    lowStock: low.slice(0, 10),
    settings: { brandName: settings.brandName, currency: settings.currencySymbol },
  };
}

async function ownerItems(ctx: TenantContext, wanted: string | null): Promise<Json> {
  const status = wanted && (STATUSES as string[]).includes(wanted) ? (wanted as ProductStatus) : undefined;
  const [all, settings, vendors] = await Promise.all([listProducts(ctx, status ? { status } : {}), getSettings(ctx), listVendors(ctx)]);
  const vendorName = new Map(vendors.map((v) => [v.chatId, v.name]));
  // The price shown is the selling price under the CURRENT settings (same rule as the WhatsApp preview).
  const items = all.slice(0, MAX_ITEMS).map((p) => ({
    id: p.id,
    title: captionTitle(p.rawCaption || p.vendorName || p.id, 80),
    status: p.status,
    price: renderProduct(p, settings, null).price,
    stock: p.stock ?? null,
    vendor: vendorName.get(p.vendorChatId) ?? p.vendorName ?? '',
    needsReview: p.needsReview,
    createdAt: p.createdAt,
  }));
  return { items, total: all.length, shown: items.length };
}

const orderOut = (o: Order): Json => ({
  id: o.id, number: o.number, customerName: o.customerName, status: o.status,
  lines: o.lines.map((l) => ({ title: l.title, qty: l.qty, unitPrice: l.unitPrice })),
  total: round(o.total), source: o.source, createdAt: o.createdAt, paidAt: o.paidAt, deliveredAt: o.deliveredAt,
});

async function ownerOrders(ctx: TenantContext, wanted: string | null): Promise<Json> {
  const openOnly = wanted === 'open';
  const all = await listOrders(ctx, openOnly ? { status: ['pending', 'paid'] } : {});
  return { orders: all.slice(0, MAX_ORDERS).map(orderOut), total: all.length, shown: Math.min(all.length, MAX_ORDERS) };
}

async function adminTenants(deps: WebDeps): Promise<Json> {
  const live = new Map(deps.sessions.list().map((c) => [c.id, c]));
  const tenants = (await listTenants())
    .map((t) => ({ id: t.id, label: t.label ?? '', number: t.number, status: t.status, plan: t.plan, expiresAt: t.expiresAt, control: isControlTenant(t), running: live.has(t.id), online: live.get(t.id)?.online ?? false }))
    .sort((a, b) => Number(b.control) - Number(a.control) || a.id.localeCompare(b.id));
  return { tenants };
}

function adminProblems(deps: WebDeps): Json {
  const list = deps.sessions.list();
  return {
    problems: problemCounts(),
    recent: recentProblems(25),
    sessions: { running: list.length, online: list.filter((c) => c.online).length, max: config.maxSessions },
    memory: { rssMb: rssMb(), softMb: config.memSoftMb, hardMb: config.memHardMb },
  };
}

const bearer = (req: http.IncomingMessage): string => {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
};

export type WebHandler = (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => Promise<boolean>;

/** Returns true when the request was handled; false lets the caller answer 404. */
export function createWeb(deps: WebDeps): WebHandler {
  const attempts = new Map<string, { n: number; reset: number }>();
  const WINDOW_MS = 10 * 60_000;
  const MAX_ATTEMPTS = 10;

  function limited(ip: string, now = Date.now()): boolean {
    if (attempts.size > 500) for (const [k, v] of attempts) if (v.reset <= now) attempts.delete(k);
    const cur = attempts.get(ip);
    if (!cur || cur.reset <= now) { attempts.set(ip, { n: 1, reset: now + WINDOW_MS }); return false; }
    cur.n++;
    return cur.n > MAX_ATTEMPTS;
  }

  return async (req, res, url) => {
    const path = url.pathname;
    const method = (req.method || 'GET').toUpperCase();
    if (path !== '/dashboard' && !path.startsWith('/api/web/')) return false;

    if (path === '/dashboard') {
      if (!config.webDashboard) { json(res, 404, { ok: false, error: 'The web dashboard is switched off.' }); return true; }
      if (method !== 'GET' && method !== 'HEAD') { json(res, 405, { ok: false, error: 'Method not allowed.' }); return true; }
      html(res, DASHBOARD_HTML);
      return true;
    }

    if (!config.webDashboard) { json(res, 404, { ok: false, error: 'The web dashboard is switched off.' }); return true; }

    try {
      if (path === '/api/web/login') {
        if (method !== 'POST') { json(res, 405, { ok: false, error: 'Method not allowed.' }); return true; }
        const ip = (req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
        if (limited(ip)) { json(res, 429, { ok: false, error: 'Too many tries. Wait 10 minutes, then send .web again.' }); return true; }
        let code = '';
        try { code = String((JSON.parse(await readBody(req)) as { code?: unknown })?.code ?? ''); } catch { code = ''; }
        const login = await loginWithCode(code);
        if (!login) {
          // A dead customer with a still-valid token must not get in: check the record exists.
          json(res, 401, { ok: false, error: 'That code is wrong or has expired. Send .web in WhatsApp for a new one.' });
          return true;
        }
        const tenant = await getTenant(login.tenant);
        if (!tenant) { json(res, 401, { ok: false, error: 'That account no longer exists.' }); return true; }
        json(res, 200, { ok: true, token: login.token, role: login.admin ? 'admin' : 'owner', tenant: login.tenant, expiresAt: login.expiresAt });
        return true;
      }

      const who = await verifyToken(bearer(req));
      if (!who) { json(res, 401, { ok: false, error: 'Login required. Send .web in WhatsApp for a code.' }); return true; }
      const record = await getTenant(who.tenant);
      if (!record) { json(res, 401, { ok: false, error: 'That account no longer exists.' }); return true; }
      const ctx = ctxFor(deps, who.tenant, record);
      // Admin rights follow the account, not the old token: only the control tenant's owner is admin.
      const admin = who.admin && isControlTenant(record);

      if (method !== 'GET') { json(res, 405, { ok: false, error: 'Method not allowed.' }); return true; }

      if (path === '/api/web/overview') {
        const [o, settings] = await Promise.all([ownerOverview(ctx), getSettings(ctx)]);
        json(res, 200, {
          ok: true, role: admin ? 'admin' : 'owner',
          shop: { id: record.id, label: record.label ?? '', online: ctx.online, currency: settings.currencySymbol },
          brandName: settings.brandName,
          ...o,
        });
        return true;
      }
      if (path === '/api/web/items') {
        json(res, 200, { ok: true, ...(await ownerItems(ctx, url.searchParams.get('status'))) });
        return true;
      }
      if (path === '/api/web/orders') {
        json(res, 200, { ok: true, ...(await ownerOrders(ctx, url.searchParams.get('status'))) });
        return true;
      }
      if (path === '/api/web/admin/tenants' || path === '/api/web/admin/problems') {
        if (!admin) { json(res, 403, { ok: false, error: 'Admin only.' }); return true; }
        if (path.endsWith('/tenants')) json(res, 200, { ok: true, ...(await adminTenants(deps)) });
        else json(res, 200, { ok: true, ...adminProblems(deps) });
        return true;
      }
      json(res, 404, { ok: false, error: 'Not found.' });
      return true;
    } catch (err) {
      json(res, 500, { ok: false, error: (err as Error)?.message || 'Server error.' });
      return true;
    }
  };
}
