# DEVELOPMENT ROADMAP (remaining work)

Sequence rule: keep the original order unless a technical dependency forces a change. Stage 6 is APPROVED by the user. Stages 7–9 are the ASSISTANT'S PROPOSALS assembled from things said during the conversation ("After stage 6: renewal reminders, auto-approve for trusted vendors, importing items from vendors' statuses, logo watermark, tiered pricing screen (now done), Dockerfile/Mongo (done), billing (manual for now)"; Stage-7 "go-live/ops" outline; the original analysis list). Ask the user to confirm/reorder before building them.

Completed stages (do not rebuild): 0 planning/audit, 1 multi-tenant core, 2 (+2.1–2.3) router/plugins/menus/admin, 3 (+3.1) ingestion/pricing/caption, 4 (+4.1) posting + numbered-menu swap + LID fix, 5 (+5.1, 5.2) AI customer care + plan extension + admin bootstrap + group picker, Deploy Kit v0.2.0.

---------------------------------------------------------------------------
## STAGE 6 — Orders and business tools (APPROVED, ✅ COMPLETE 2026-12-07 as v0.3.0: 119 fake-socket checks green; ⚠️ nothing verified on a real phone yet)

> The status brackets in the feature list below were written before the tests existed; every item now has automated coverage (smoke8/smoke9) but is still unverified on real WhatsApp.

1. **Objective:** turn leads into tracked sales and give resellers business visibility: take orders, track stock, report, and message opted-in customers; plus the client's price bands.
2. **Features (all coded; verification status in brackets):**
   - Price bands (Settings → Price bands: set by typing the table, try a price, clear) [✅ parser/engine tested in smoke8-A; screen untested].
   - Order conversation by the assistant in private chats (and status-reply DMs): quantity → name (ok = WhatsApp name) → address/"pickup" → summary with total (delivery fee from settings) → "yes"; cancel at any step; side questions answered by the AI then a nudge back; stock limit; two bad answers → hand-off lead; group replies → "message us directly (wa.me link)"; sold-out item → polite refusal + lead; confirm → order #N saved, stock reserved, owner notified privately with wa.me link, customer confirmation (+ `paymentInfo` when set) [pure state machine ✅; integration ⚠️ untested].
   - Orders dashboard: Open / Past orders (paged), order detail, Mark paid, Mark delivered (customer is messaged if `orderUpdates`), Send payment details, Add note, Cancel (confirm screen; returns stock), New manual order (search item → qty → name → phone → address) [untested].
   - Stock: per-item tracked count (Shop tools → Stock): set / stop tracking / mark sold out / back on sale; orders reserve atomically; reaching 0 marks sold out (+owner notice); cancel returns stock and restores sale [core ⚠️ test blocked by KI-01; UI untested].
   - Reports: Shop tools → Reports (today / 7 days), `.report [today|week]`, evening summary after `summaryHour` (default 20:00, once/day, only if something happened) [untested].
   - Broadcast list: customers opt in by messaging "subscribe" (when enabled); "STOP" always works; owner can add subscribers, view/remove, send "new arrivals" digest (items posted in last 3 days) or custom text with preview; slow throttled sender (30–90 s gaps, daily cap default 50 with warm-up, quiet hours, kill switch, rate-limit pause); completion notice [untested].
   - Settings additions: delivery fee, payment details, order updates toggle, daily summary toggle + hour; AI screen "Take orders" toggle [untested].
3. **Required modules:** `lib/orderFlow.ts`, `lib/tierText.ts`, `core/stock.ts`, `core/orders.ts`, `core/orderChat.ts`, `core/reports.ts`, `core/broadcast.ts`, `ui/businessScreens.ts`, `plugins/business.ts`, edits to `core/aicare.ts`, `plugins/aicare.ts`, `plugins/menu.ts`, `ui/aiScreens.ts`, `core/settings.ts`, `core/catalog.ts`, `core/render.ts`, `config.ts`.
4. **Technical requirements:** atomic stock via store `mutate`; sequential order numbers via `order_meta.seq`; no model in the order flow; no names/addresses in public groups; per-tenant stores only; reuse posting policy (`canSendNow`, warm-up) for broadcast; strict test waits; Home numbering documented.
5. **Dependencies:** AI care engine (`answerInquiry`), `notifyOwner` (publisher), queue meta (shared pause), `postingPolicy`, `productSearch`, `render`.
6. **Integration requirements:** WhatsApp sends to customers (order updates, payment details, subscribe/STOP confirmations, broadcasts) via `ctx.getSock().sendMessage`; owner notices in own chat; MongoDB atomicity of `mutate`.
7. **Testing requirements:** finish smoke8 (A, B pass; fix KI-01; C orders; D assistant order scenarios) and write smoke9 (dashboard orders/new order/stock/reports/broadcast/subscribers/settings; business plugin subscribe/STOP; `maybeSendSummary`; `broadcastTick` policy). Detailed scenario list in NEXT_STAGE_IMPLEMENTATION_GUIDE.md. All previous suites must still pass.
8. **Acceptance criteria:** tsc clean; `npm test` (now including smoke8/9) fully green; every Stage-6 feature above has ≥1 test; README/.env.example/docs updated; version 0.3.0; `reseller-core-stage6.zip` delivered with an honest statement of what was only tested with fakes; user told the price-band edge quirk (KI-07); real-phone checklist given.
9. **Deliverables:** `reseller-core-stage6.zip`, updated docs and handover files (this package updated: status, TODO, known issues).

## PILOT PHASE (not a code stage; in parallel, user-driven)
`docs/PILOT.md`: safe limits (daily 10, gaps 90–180 s, status OFF, AI OFF until posting verified), Day 1 intake, Day 2 posting to a test group, Day 3 AI. Collect: logs (`[boot]`, `[halted]`, `post failed`, `ai reply blocked`), wrong parses (digits changed), `MENU_DEBUG` output, `/health` memory. Findings must be triaged before building Stages 7+. The pilot may reorder everything below.

---------------------------------------------------------------------------
## STAGE 7 — Operations, billing and onboarding (✅ COMPLETE 2026-12-22 as v0.4.0; 141 fake-socket checks green; not yet tried on a real phone)
Delivered: renewal reminders, plan/payment records and admin screens, notice to all customers, platform activity, alerts (reconnect, rate limit, memory), Render guide, runbook, onboarding message and terms template. Deferred: the self-serve onboarding request flow (still "not discussed in detail"), delete-a-customer-and-their-data (KI-28). The original proposal text follows for reference.

1. Objective: run the service as a business without manual babysitting.
2. Features: renewal reminders to customers before expiry (e.g. 3 days and 1 day) and an expiry notice, sent from the control tenant; simple payment/plan records per tenant (plans `trial`, monthly; amounts; paid-through date) and `.admin` screens for them; `.admin` broadcast to all customers (maintenance notices); platform analytics (tenants, active sessions, items posted/orders across tenants); health/alert messages to the admin (needs_relink, rate limits, memory soft limit hit, repeated reconnect failures); Render deployment guide + sleep/keep-alive policy; backup/export guidance (Mongo export, tenant list); runbooks (re-link a customer, move hosts, restore); onboarding message with the terms and ban-risk disclosure (draft text exists in PILOT.md) and a short customer welcome/tutorial message; optional self-serve onboarding request flow (customer messages the admin; admin approves) ❓ not discussed in detail.
3. Modules/files (suggested): `core/billing.ts`, `core/reminders.ts`, `ui/adminScreens.ts` extension in `plugins/admin.ts`, `docs/DEPLOY_RENDER.md`, `docs/RUNBOOK.md`.
4. Technical: reminders must be idempotent (store last-sent markers), throttled, quiet hours, use the control tenant's session; never message customers without an existing relationship.
5. Dependencies: Stage 6 done; control tenant online.
6. Integration: WhatsApp sends from the control tenant; Mongo.
7. Testing: simulated clock; idempotency; quiet hours; expired/extend interplay with `extendCustomer`.
8. Acceptance: reminders sent exactly once per threshold; admin can see plan state and payment record; docs for Render; tests green.
9. Deliverables: `reseller-core-stage7.zip` + docs.

## STAGE 8 — Automation and intake extensions (✅ COMPLETE 2026-12-22: v0.5.0 + v0.6.0 (8d); 171 fake-socket checks green; not yet tried on a real phone)
Delivered: auto-approve for trusted vendors, post from a chosen hour, caption header/footer, multi-item orders, Status/DM vendor intake (off by default), and **8d (v0.6.0): logo watermark on posted photos and duplicate-photo detection** (user accepted native modules; sharp 0.35.6). Still parked/dropped: marginal price mode (dropped), per-tenant plugin flags/prefix (low value). The original proposal text follows for reference.
1. Objective: reduce the reseller's manual approval work and widen intake sources.
2. Features: auto-approve for trusted vendors (per-vendor switch; only items with confident prices; still within posting limits); ingest vendors' STATUS posts and vendor DMs as sources (vendors who don't use groups; noted in D-07 discussion and Stage-5.2 summary); logo watermark on photos ⚠️ needs image processing (`sharp` is a native module and conflicts with the "no native modules in the Docker image" rule — decide: pure-JS library, prebuilt `sharp` binaries, or skip); perceptual-hash dedupe (needs image decoding); marginal ("tax-bracket") price-band mode if the client wants monotonic prices (KI-07); per-tenant plugin enable flags and per-tenant prefix; scheduled posting time; caption templates; multi-item orders (current orders hold one product line; the data model already supports several lines).
3. Modules: `ingest.ts` extension, new `statusIngest` hook, `lib/watermark.ts` (TBD), settings/screens.
4. Technical: status messages arrive as `status@broadcast` (ignored today); respect memory limits when decoding images.
5. Dependencies: pilot feedback; Stage 6.
6–9. Testing: fixtures of real vendor status/DM shapes (get from the pilot); acceptance: items from status/DM sources appear in Items with correct parsing; auto-approve never posts an unsure price.

## STAGE 9 — Scale and polish (🚧 PARTIAL: v0.7.0 built load/memory profiling and observability; v0.8.0 built external metrics docs/guards and the web dashboard; Postgres verification, data protection and i18n stay 📋 PROPOSED; sharding PARKED)
✅ Done 2026-12-26 (v0.7.0, 176 checks): **load/memory profiling** (`scripts/profileMemory.mjs`, `npm run profile`; measured ~14MB per unlinked Baileys session, base ~186–246MB on the sandbox; real host `/metrics` reading: 174.4MB RSS with 2 linked sessions online of 4, 0 errors/warnings, under the 380MB soft limit) and **observability** (in-process counters + bounded Problems ring, `GET /metrics` JSON / `?format=prom`, `LOG_FORMAT=json` structured logs, Admin → 🩺 Problems as option 8, `.admin problems`). The CI workflow (`.github/workflows/ci.yml`) was added and then **removed the same day** at the user's request; `npm test` runs locally. See CURRENT_PROJECT_STATUS.md.
✅ Done 2026-12-26 (v0.8.0, 179 checks): **external metrics** (Prometheus text gains problem totals by level, memory limit gauges and `reseller_tenant_online{tenant}`; optional `METRICS_TOKEN` guards `/metrics`; `docs/MONITORING.md` with scrape setup, alert rules and dashboard panels — no outside service was actually connected) and **web dashboard** (approved by the user this time: `/dashboard` served by the bot, login with a one-time code from `.web`, owner view = figures/items/orders read-only, admin view = customers + problems, `WEB_DASHBOARD=off`, `PUBLIC_URL`). Design: WhatsApp-code login instead of passwords, hashes stored, no phone numbers sent to the page, read-only v1.
Still proposed: i18n; data-protection tooling (export/delete a customer's data, retention policy; NDPR review ❓); Postgres adapter verification. (External: a real dashboard account and browser check of the page.)
Parked 2026-12-26 by the user: **tenant sharding across workers** (each tenant on exactly one worker; `mutate` locks are in-process). Reason: Render Free and Botkeep Free give one server slot per account (Botkeep Free: 512MB total RAM), so two always-on workers are not possible on free hosting. Design notes (owner by hash + manual `shard` pin, reconcile loop, platform jobs on worker 0 only, tenant-record writes via worker 0) were discussed but not written to code. Revisit when a host with several always-on instances and enough RAM per instance is available.
Acceptance and tests to be defined when approved.

---------------------------------------------------------------------------
## BACKLOG (small items discussed, unscheduled)
- Status posting uses the FIRST photo/video only (no multi-photo statuses).
- Weekly summary is on-demand only (`.report week`), not auto-sent.
- "Where is my order?" currently hands over to the owner (no order lookup by customer).
- Documents/PDF catalogs, voice notes from vendors are ignored.
- No editing of a product's caption in the dashboard (only price override, approve/ignore).
- No customer-facing opt-in flow beyond the "subscribe"/"STOP" keywords.
- Admin can't yet edit a customer's label/number from the menu.
- `docs/DEPLOY.md` is Koyeb-specific.
