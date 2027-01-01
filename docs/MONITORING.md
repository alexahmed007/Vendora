# Monitoring the bot from outside

The bot already serves its own figures. You do not need to install anything on the server:

- `GET /health` — alive check: version, storage, uptime, memory, session states. No phone numbers.
- `GET /metrics` — JSON counters, problems, memory, sessions.
- `GET /metrics?format=prom` — the same figures as Prometheus text.

This page shows how to connect an outside service that **scrapes** those addresses (asks them
on a timer, keeps history, and alerts you).

> **Not yet tried against a live outside service.** The endpoints and the text format are tested
> (smoke17 and smoke18). The steps below follow each service's public documentation; none was
> opened with a real account while this was written. Do the first scrape by hand (curl) before
> you trust a dashboard.

## 1. Before you connect anything

1. Your bot must have a public `https://` address (Render/Koyeb give you one).
2. **Protect `/metrics` with a token.** On the host, set:

       METRICS_TOKEN=some-long-random-string

   Then `/metrics` answers `401` unless the request sends
   `Authorization: Bearer <token>` or `?token=<token>`.
   `/health` stays open, because the host's own health check cannot send a header.
   Put the token in the scrape URL as `?token=...` (Simpler for scrapers that only take a URL).
3. Check from your computer:

       curl -s "https://YOUR-BOT/metrics?format=prom&token=YOUR_TOKEN" | head
       curl -s "https://YOUR-BOT/health"

   If you see `reseller_build_info` lines and `"ok":true`, you are ready.

## 2. What the Prometheus text contains

| Metric | Type | What it tells you |
| --- | --- | --- |
| `reseller_build_info{version="x"}` | gauge | Running version (always 1). |
| `reseller_uptime_seconds` | gauge | Seconds since start. A drop means a restart. |
| `reseller_sessions_running`, `reseller_sessions_online`, `reseller_sessions_max` | gauge | Sessions held, online, and the cap. |
| `reseller_tenant_online{tenant="id"}` | gauge | 1 when that customer's session is online. The id only, never a phone number. |
| `reseller_memory_rss_bytes`, `reseller_memory_heap_used_bytes`, ... | gauge | Memory now. |
| `reseller_memory_limit_soft_bytes`, `reseller_memory_limit_hard_bytes` | gauge | The guard limits (`MEM_SOFT_MB`, `MEM_HARD_MB`). |
| `reseller_problems_total{level="warn"\|"error"}` | counter | Warnings and errors since start. |
| `reseller_messages_received_total`, `reseller_messages_handled_total`, `reseller_commands_total` | counter | Traffic. |
| `reseller_posts_sent_total`, `reseller_posts_failed_total`, `reseller_posts_retry_total` | counter | Posting. |
| `reseller_items_created_total`, `reseller_items_repost_total`, `reseller_items_duplicate_total` | counter | Vendor intake. |
| `reseller_ai_replies_total`, `reseller_ai_handoffs_total`, `reseller_ai_failures_total` | counter | AI customer care. |
| `reseller_reconnects_total`, `reseller_alerts_total`, `reseller_errors_total`, `reseller_warnings_total` | counter | Connection health. |

Counters reset when the bot restarts (they live in memory). Alerts should use `rate()` or
`increase()`, or check a gauge. The full list is in `src/core/metrics.ts`.

## 3. Connect a scraping service

Any service that can scrape a Prometheus endpoint works. Common free starting points:

- **Grafana Cloud** (free tier includes a hosted Prometheus that can scrape a public target, plus dashboards and alert rules).
- **Better Stack** (uptime checks plus metrics).
- **Your own Prometheus + Grafana** on a laptop or a second server.

The setting names differ, but every one asks for the same three things:

1. **Scrape URL:** `https://YOUR-BOT/metrics?format=prom&token=YOUR_TOKEN`
   (if the service lets you set a header instead, use the URL without `?token=...` and send
   `Authorization: Bearer YOUR_TOKEN`).
2. **Scrape interval:** 60 seconds is enough for a small bot. 15–30 seconds is fine too.
3. **Job name:** `reseller-bot`.

If you run your own Prometheus, this goes in `prometheus.yml`:

    scrape_configs:
      - job_name: reseller-bot
        scrape_interval: 60s
        metrics_path: /metrics
        params:
          format: [prom]
          token: [YOUR_TOKEN]
        static_configs:
          - targets: ["YOUR-BOT-HOST"]

## 4. Alert rules worth having

These are examples for a Prometheus-compatible alert rule file. Adjust the host label and the
thresholds to your plan.

    groups:
      - name: reseller-bot
        rules:
          - alert: BotDown
            expr: up{job="reseller-bot"} == 0
            for: 5m
            labels: { severity: critical }
            annotations: { summary: "The bot's /metrics stopped answering for 5 minutes." }

          - alert: BotRestarted
            expr: reseller_uptime_seconds < 300
            for: 0m
            labels: { severity: warning }
            annotations: { summary: "The bot restarted (uptime under 5 minutes)." }

          - alert: MemoryNearSoftLimit
            expr: reseller_memory_rss_bytes / reseller_memory_limit_soft_bytes > 0.85
            for: 10m
            labels: { severity: warning }
            annotations: { summary: "Memory is above 85% of the soft limit." }

          - alert: CustomerOffline
            expr: reseller_tenant_online{tenant!="control"} == 0
            for: 15m
            labels: { severity: warning }
            annotations: { summary: "Customer {{ $labels.tenant }} has been offline for 15 minutes." }

          - alert: ErrorsRising
            expr: increase(reseller_errors_total[15m]) > 5
            labels: { severity: warning }
            annotations: { summary: "More than 5 errors in 15 minutes." }

          - alert: PostsFailing
            expr: increase(reseller_posts_failed_total[15m]) > 3
            labels: { severity: warning }
            annotations: { summary: "Several posts failed in 15 minutes." }

If your service has no rule engine, use its **uptime monitor** on
`https://YOUR-BOT/health` (expect HTTP 200) and watch the dashboard by eye.

## 5. A simple dashboard

Put these panels on one board:

- **Up:** `up{job="reseller-bot"}` and `reseller_uptime_seconds`.
- **Sessions:** `reseller_sessions_online`, `reseller_sessions_running`, `reseller_sessions_max`.
- **Memory:** `reseller_memory_rss_bytes` against `reseller_memory_limit_soft_bytes` and
  `reseller_memory_limit_hard_bytes` on the same graph.
- **Customers online:** `reseller_tenant_online`.
- **Errors and warnings:** `rate(reseller_errors_total[5m])`, `rate(reseller_warnings_total[5m])`.
- **Posting:** `rate(reseller_posts_sent_total[5m])`, `rate(reseller_posts_failed_total[5m])`.
- **AI:** `rate(reseller_ai_replies_total[5m])`, `rate(reseller_ai_failures_total[5m])`.
- **Messages:** `rate(reseller_messages_received_total[5m])`.

## 6. Limits to keep in mind

- One bot process exposes its own numbers only. There is no worker sharding (parked), so
  there is one target.
- Values are from memory. After a restart the counters start at 0 again; graphs show a drop.
- Do not scrape more often than every 15 seconds; there is no need and it costs CPU.
- `/metrics` has no phone numbers or message text, but it does show customer ids in
  `reseller_tenant_online`. Keep the token private anyway.
- The bot's own built-in view is still there: Admin → 🩺 Problems, `.admin problems`, and the
  web dashboard's admin sections (below).

## 7. The web dashboard (built into the bot)

No outside service is needed for this. It is served by the bot itself at
`https://YOUR-BOT/dashboard`.

1. Set `PUBLIC_URL=https://YOUR-BOT` on the host so the `.web` reply shows the full link
   (optional, the link is still shown as `/dashboard` without it).
2. In WhatsApp, in your own chat with the bot, send `.web` (with your prefix).
   The bot replies with a code like `ABCD-EFGH`, valid 10 minutes and usable once.
3. Open `/dashboard` and type the code. The login lasts 12 hours.

Owners see their shop only: today and 7-day figures, post queue state, low stock, items
(selling price under current settings), and orders (no customer phone numbers). The platform
admin (the control tenant) also sees the customers list and the problems list.

Turn the whole page and its API off with `WEB_DASHBOARD=off`.

It is **read-only** in this version: to approve items, change prices, mark orders paid or
change settings, use the WhatsApp menus. It is also a plain page with no outside scripts; the
page was not reviewed in a real browser yet (only the HTTP responses are tested).
