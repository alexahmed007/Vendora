/**
 * The whole web dashboard: one HTML page with inline CSS and JavaScript, no build step and no
 * outside scripts. It talks only to /api/web/* on the same address. Every value coming from the
 * API is inserted with textContent (never as HTML), so a product title or customer name cannot
 * inject markup.
 */
export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Dashboard</title>
<style>
  :root { color-scheme: light dark; --line: #8884; --muted: #888; --ok: #1a7f37; --warn: #b26a00; --bad: #b42318; --accent: #0b6bcb; }
  * { box-sizing: border-box; }
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; padding: 16px; line-height: 1.45; }
  main { max-width: 980px; margin: 0 auto; }
  h1 { font-size: 1.35rem; margin: 0; }
  h2 { font-size: 1.05rem; margin: 22px 0 8px; }
  header { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; border-bottom: 1px solid var(--line); padding-bottom: 10px; }
  header .who { color: var(--muted); font-size: .9rem; margin-right: auto; }
  button { font: inherit; padding: 6px 12px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: inherit; cursor: pointer; }
  button.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
  input { font: inherit; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: inherit; width: 190px; letter-spacing: .08em; text-transform: uppercase; }
  .card { border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; }
  .login { max-width: 420px; margin: 40px auto; }
  .login p { color: var(--muted); font-size: .92rem; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
  .stat b { display: block; font-size: 1.35rem; }
  .stat span { color: var(--muted); font-size: .85rem; }
  table { width: 100%; border-collapse: collapse; font-size: .92rem; }
  th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { color: var(--muted); font-weight: 600; }
  .scroll { overflow-x: auto; }
  .ok { color: var(--ok); } .warn { color: var(--warn); } .bad { color: var(--bad); } .muted { color: var(--muted); }
  .err { color: var(--bad); min-height: 1.2em; }
  .hidden { display: none; }
</style>
</head>
<body>
<main>
  <section id="login" class="card login">
    <h1>Dashboard login</h1>
    <p>In your WhatsApp, in your own chat with the bot (not a group), send <b>.web</b> (with your prefix). It replies with a one-time code. Type it here.</p>
    <form id="loginForm" class="row">
      <input id="code" autocomplete="off" spellcheck="false" placeholder="ABCD-EFGH" maxlength="12" required>
      <button class="primary" type="submit">Log in</button>
    </form>
    <p id="loginErr" class="err"></p>
  </section>

  <section id="app" class="hidden">
    <header>
      <h1 id="shopName">Dashboard</h1>
      <span class="who" id="who"></span>
      <button id="refresh" type="button">Refresh</button>
      <button id="logout" type="button">Log out</button>
    </header>
    <p id="appErr" class="err"></p>

    <h2>Overview</h2>
    <div class="grid" id="stats"></div>
    <p class="muted" id="queueLine"></p>
    <p class="muted" id="lowStockLine"></p>

    <h2>Items</h2>
    <div class="scroll"><table id="itemsTable">
      <thead><tr><th>Item</th><th>Price</th><th>Status</th><th>Stock</th><th>From</th><th>Added</th></tr></thead>
      <tbody></tbody>
    </table></div>

    <h2>Orders</h2>
    <div class="scroll"><table id="ordersTable">
      <thead><tr><th>#</th><th>Customer</th><th>Items</th><th>Total</th><th>Status</th><th>When</th></tr></thead>
      <tbody></tbody>
    </table></div>

    <section id="adminBox" class="hidden">
      <h2>Customers (admin)</h2>
      <div class="scroll"><table id="tenantsTable">
        <thead><tr><th>Customer</th><th>Number</th><th>Status</th><th>Plan ends</th><th>Session</th></tr></thead>
        <tbody></tbody>
      </table></div>
      <h2>Problems (admin)</h2>
      <p class="muted" id="problemLine"></p>
      <div class="scroll"><table id="problemsTable">
        <thead><tr><th>When</th><th>Level</th><th>Customer</th><th>Event</th><th>Message</th></tr></thead>
        <tbody></tbody>
      </table></div>
    </section>
  </section>
</main>
<script>
(function () {
  var KEY = 'rb_web_token';
  var $ = function (id) { return document.getElementById(id); };
  var token = sessionStorage.getItem(KEY) || '';

  function el(tag, text, cls) {
    var e = document.createElement(tag);
    if (text !== undefined && text !== null) e.textContent = String(text);
    if (cls) e.className = cls;
    return e;
  }
  async function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ 'content-type': 'application/json' }, token ? { authorization: 'Bearer ' + token } : {}, opts.headers || {});
    var res = await fetch(path, opts);
    var body = null;
    try { body = await res.json(); } catch (e) { body = null; }
    if (res.status === 401 && path !== '/api/web/login') { logout(); throw new Error('Your login expired. Send .web again in WhatsApp.'); }
    if (!res.ok || !body || body.ok === false) throw new Error((body && body.error) || ('Request failed (' + res.status + ')'));
    return body;
  }
  function logout() {
    token = '';
    sessionStorage.removeItem(KEY);
    $('app').classList.add('hidden');
    $('login').classList.remove('hidden');
  }
  function money(n, sym) { return (sym || '') + Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 }); }
  function when(ts) { if (!ts) return ''; var d = new Date(ts); return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
  function dateOnly(ts) { return ts ? new Date(ts).toLocaleDateString() : 'no expiry'; }
  function statusClass(s) { return s === 'posted' || s === 'delivered' || s === 'paid' || s === 'active' || s === 'online' ? 'ok' : s === 'failed' || s === 'expired' || s === 'soldout' || s === 'offline' ? 'bad' : s === 'pending' || s === 'queued' || s === 'new' || s === 'paused' ? 'warn' : ''; }
  function emptyRow(tbody, cols, text) {
    var tr = document.createElement('tr'); var td = el('td', text, 'muted'); td.colSpan = cols; tr.appendChild(td); tbody.appendChild(tr);
  }
  function stat(label, value, cls) {
    var d = el('div', null, 'card stat'); d.appendChild(el('b', value, cls)); d.appendChild(el('span', label)); return d;
  }

  async function load() {
    var me = await api('/api/web/overview');
    $('shopName').textContent = me.brandName || me.shop.label || me.shop.id;
    $('who').textContent = (me.role === 'admin' ? 'Admin · ' : 'Owner · ') + me.shop.id + (me.shop.online ? ' · online' : ' · offline');
    var sym = me.shop.currency;
    var t = me.today, w = me.week;
    var stats = $('stats'); stats.textContent = '';
    stats.appendChild(stat('Orders today', t.orders.created));
    stats.appendChild(stat('Money in today', money(t.revenue, sym)));
    stats.appendChild(stat('Orders (7 days)', w.orders.created));
    stats.appendChild(stat('Money in (7 days)', money(w.revenue, sym)));
    stats.appendChild(stat('Open orders', me.open.count + ' · ' + money(me.open.value, sym)));
    stats.appendChild(stat('Posts today', t.posts));
    stats.appendChild(stat('AI replies (7 days)', w.aiReplies));
    stats.appendChild(stat('New items (7 days)', w.imported));
    stats.appendChild(stat('New leads (7 days)', w.newLeads));
    stats.appendChild(stat('Items: new / posted', me.counts.new + ' / ' + me.counts.posted));
    $('queueLine').textContent = 'Posting: ' + (me.queue.enabled ? 'on' : 'paused') + ' · ' + me.queue.sentToday + '/' + me.queue.limitToday + ' today · ' + me.queue.pending + ' queued · ' + me.queue.failed + ' failed';
    $('lowStockLine').textContent = me.lowStock.length ? 'Low stock: ' + me.lowStock.map(function (x) { return x.title + ' (' + x.stock + ')'; }).join(', ') : 'No low stock.';

    var items = await api('/api/web/items');
    var ib = $('itemsTable').tBodies[0]; ib.textContent = '';
    if (!items.items.length) emptyRow(ib, 6, 'No items yet.');
    items.items.forEach(function (p) {
      var tr = document.createElement('tr');
      tr.appendChild(el('td', p.title));
      tr.appendChild(el('td', p.price === null ? '—' : money(p.price, sym)));
      tr.appendChild(el('td', p.status, statusClass(p.status)));
      tr.appendChild(el('td', p.stock === null ? 'not tracked' : p.stock));
      tr.appendChild(el('td', p.vendor || ''));
      tr.appendChild(el('td', when(p.createdAt), 'muted'));
      ib.appendChild(tr);
    });

    var orders = await api('/api/web/orders');
    var ob = $('ordersTable').tBodies[0]; ob.textContent = '';
    if (!orders.orders.length) emptyRow(ob, 6, 'No orders yet.');
    orders.orders.forEach(function (o) {
      var tr = document.createElement('tr');
      tr.appendChild(el('td', '#' + o.number));
      tr.appendChild(el('td', o.customerName));
      tr.appendChild(el('td', o.lines.map(function (l) { return l.title + ' ×' + l.qty; }).join(', ')));
      tr.appendChild(el('td', money(o.total, sym)));
      tr.appendChild(el('td', o.status, statusClass(o.status)));
      tr.appendChild(el('td', when(o.createdAt), 'muted'));
      ob.appendChild(tr);
    });

    if (me.role === 'admin') {
      $('adminBox').classList.remove('hidden');
      var tenants = await api('/api/web/admin/tenants');
      var tb = $('tenantsTable').tBodies[0]; tb.textContent = '';
      tenants.tenants.forEach(function (x) {
        var tr = document.createElement('tr');
        tr.appendChild(el('td', (x.label || x.id) + (x.control ? ' (you)' : '')));
        tr.appendChild(el('td', x.number ? '+' + x.number : ''));
        tr.appendChild(el('td', x.status, statusClass(x.status)));
        tr.appendChild(el('td', dateOnly(x.expiresAt)));
        tr.appendChild(el('td', x.online ? 'online' : x.running ? 'running' : 'stopped', statusClass(x.online ? 'online' : x.running ? 'pending' : 'offline')));
        tb.appendChild(tr);
      });
      var probs = await api('/api/web/admin/problems');
      $('problemLine').textContent = 'Sessions ' + probs.sessions.online + ' online of ' + probs.sessions.running + ' running (max ' + probs.sessions.max + ') · memory ' + probs.memory.rssMb + 'MB · errors ' + probs.problems.error + ' · warnings ' + probs.problems.warn;
      var pb = $('problemsTable').tBodies[0]; pb.textContent = '';
      if (!probs.recent.length) emptyRow(pb, 5, 'No warnings or errors since start.');
      probs.recent.forEach(function (p) {
        var tr = document.createElement('tr');
        tr.appendChild(el('td', when(p.at), 'muted'));
        tr.appendChild(el('td', p.level === 'error' ? 'error' : 'warning', p.level === 'error' ? 'bad' : 'warn'));
        tr.appendChild(el('td', p.tenant || ''));
        tr.appendChild(el('td', p.event));
        tr.appendChild(el('td', p.msg));
        pb.appendChild(tr);
      });
    } else {
      $('adminBox').classList.add('hidden');
    }
  }

  var busy = false;
  async function refresh() {
    if (busy) return;
    busy = true; $('appErr').textContent = '';
    try { await load(); } catch (e) { $('appErr').textContent = e.message || String(e); } finally { busy = false; }
  }

  $('loginForm').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    $('loginErr').textContent = '';
    try {
      var r = await api('/api/web/login', { method: 'POST', body: JSON.stringify({ code: $('code').value }) });
      token = r.token; sessionStorage.setItem(KEY, token);
      $('code').value = '';
      $('login').classList.add('hidden'); $('app').classList.remove('hidden');
      await refresh();
    } catch (e) { $('loginErr').textContent = e.message || String(e); }
  });
  $('refresh').addEventListener('click', refresh);
  $('logout').addEventListener('click', logout);

  if (token) {
    $('login').classList.add('hidden'); $('app').classList.remove('hidden');
    refresh();
    setInterval(function () { if (!document.hidden) refresh(); }, 60000);
  }
})();
</script>
</body>
</html>
`;
