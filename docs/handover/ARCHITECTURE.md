# ARCHITECTURE: Reseller Bot (package `reseller-bot`, working tree `reseller-core`)

Status legend used in all handover files:
- ✅ VERIFIED = covered by the automated tests in `scripts/` (these use FAKE sockets and a local JSON store; they never touch real WhatsApp).
- 🟡 USER-REPORTED = the user said it worked on a real phone/host; not independently verified.
- ⚠️ UNVERIFIED = built and unit-tested only; never confirmed on real WhatsApp / real host / real model.
- 🚧 IN PROGRESS, 📋 PLANNED, ❓ UNCERTAIN.

Snapshot date: 2026-12-22. Package version: 0.6.0 (Stage 8d: `core/imageTools.ts` (sharp: dHash, logo, watermark), `core/branding.ts` (logo in `assets`), `core/mediaDownload.ts` (shared download + one-image gate), `lib/perceptualHash.ts`, duplicate flags in `ingest.ts`/`catalog.ts`, `askImage` in `ui/appUi.ts`, `sharp` 0.35.6 pinned + sharp linux-x64 build in Dockerfile, 16 suites / 171 checks); before that 0.5.0 (Stage 8: `autoApprove.ts`, `captionTemplate.ts`, `schedule.ts`, multi-item `orderFlow.ts`, person vendors in `ingest.ts`); before that 0.4.1 (delete a customer and their data: `deleteCustomer.ts`, `purge.ts`, `SessionManager.removeTenant`); before that 0.4.0 (Stage 7: billing, reminders, alerts, activity, notices); before that 0.3.5 (monotonic band prices, `bandPrice`/`resalePrice`); before that 0.3.4 (Baileys 7.2.4, `recoverStaleBroadcasts` on tenant start, Gemini list refresh); before that 0.3.3 (AI model lists + `.ai check`, exact-profit bands via `Tier.addAmount`); before that 0.3.2 (Stage 6 release + pilot fixes: `lib/shopTalk.ts`, `aiAudience`, plan-expiry hardening, `planEnded()`; new `core/welcome.ts`, `welcomedAt` on tenants, `linked` event), Baileys 7.2.4 (exact pin), Node 22 (`.node-version`; engines `>=20.19.0 <25`). All Stage-6 modules below are tested with fakes (smoke8/smoke9); none is verified on real WhatsApp. New pure helper: `src/lib/productTitle.ts` (`captionTitle`, item names without prices).

---------------------------------------------------------------------------
## 1. What the system is

A multi-tenant WhatsApp bot, run as ONE Node process, that gives each "reseller" (tenant) their own WhatsApp session (linked-device login using a pairing code). For each reseller it:
1. watches wholesale vendors' WhatsApp groups (ingestion),
2. turns vendor posts into catalog items with the vendor's price parsed and the reseller's own price applied (price engine + caption cleaning),
3. lets the reseller approve items, then posts them slowly and safely to the reseller's own customer groups and (optionally) WhatsApp status (posting),
4. answers the reseller's customers with an AI assistant grounded ONLY in the reseller's catalog, hands orders/discounts/complaints to the owner, and (Stage 6, in progress) takes orders, tracks stock, sends reports and broadcasts to opted-in customers.
The platform owner ("admin", the user Alex) manages all tenants from WhatsApp via `.admin`.

The bot account IS the reseller's own WhatsApp account (linked device). Therefore: the owner answers menus by typing; buttons were abandoned; menus open in the owner's own "Message yourself" chat.

---------------------------------------------------------------------------
## 2. Technology stack (exact, from package.json / lockfile)

- Runtime: Node.js >= 20.19.0 (engines). Docker image uses `node:22-bookworm-slim`. Sandbox testing used Node v22.23.5.
- Language: TypeScript 5.x, strict, ESM (`"type": "module"`, module/moduleResolution NodeNext, target ES2022), compiled with `tsc` to `dist/`. Top-level await is used in `src/index.ts` and `src/cli.ts`.
- WhatsApp: `@whiskeysockets/baileys` 7.2.4 (exact pin; upgrade deliberately and run `npm test`). libsignal comes from the npm registry tarball (no git needed).
- Logging: `src/core/log.ts` `logLine(level, event, msg, fields)` — default text keeps `[tag] message`; `LOG_FORMAT=json` writes one JSON object per line `{ts, level, event, msg, ...fields}`. `pino` ^9 is used only as the Baileys library logger (LOG_LEVEL, default silent). Warnings/errors also go to the bounded Problems ring (`src/core/metrics.ts`).
- `@hapi/boom` ^10 (types for disconnect errors), `dotenv` ^16.
- Databases (via the user's own `pluginStore.ts`, patched): `mongoose` ^9.0.2 and `pg` ^8.16.3 are real `dependencies` (production); `better-sqlite3` ^12.5.0 and `mysql2` ^3.16.0 are `optionalDependencies` (skipped in Docker). Backend precedence: Mongo > Postgres > MySQL > SQLite > JSON files (`./data`).
- AI: plain `fetch` to provider REST APIs (no SDKs): any OpenAI-compatible endpoint (AI_BASE_URL/AI_API_KEY/AI_MODEL), Groq (`https://api.groq.com/openai/v1`, default models `openai/gpt-oss-120b`, `openai/gpt-oss-20b`), Google Gemini (`generativelanguage.googleapis.com/v1beta/models/<model>:generateContent`, default list `gemini-flash-latest`, `gemini-3.8-flash`, `gemini-3.5-flash`; `thinkingBudget: 0` is sent only to 2.5 models). Model names are defaults only: ⚠️ UNVERIFIED that they exist/perform.
- No frontend/web UI: the UI is WhatsApp text (numbered menus). HTTP surface: `GET /health` and `GET /metrics` (JSON; `?format=prom` Prometheus text) only.
- Dev/test: scripts are plain Node ESM (`scripts/smoke*.mjs`), no test framework (vitest was removed).
- `.npmrc`: `legacy-peer-deps=true`, `audit=false`, `fund=false`. `package-lock.json` exists (generated with `npm install --package-lock-only`).
- Gotcha: in the build sandbox a plain `npm install` crashed with an npm arborist error ("Cannot read properties of null (reading 'edgesOut')"); `--legacy-peer-deps --omit=optional --no-package-lock` worked, and later `npm install --package-lock-only` worked and `npm ci --omit=optional` works (simulated Docker build).

---------------------------------------------------------------------------
## 3. Process architecture

### 3.1 Boot sequence (`src/index.ts`)
1. `getAdapter()` must succeed (storage check). If a DB URL is configured but unreachable -> `[fatal]` + `process.exit(1)` (NEVER falls back to local files; `ALLOW_FILE_FALLBACK=true` is a dev-only override). Prints `[boot] reseller-bot v<version> (<build>) · node <v> · storage: <name>`.
2. `SessionManager`, `PluginHost({sessions})`, `host.bind(sessions)`, `registerPromptListener` on every new socket.
3. Event handlers: `pairingCode` -> console + `notifyAdmin`; `halted` -> console + notifyAdmin; first `online` of the control tenant -> after 45 s sends "🟢 Bot online · version · storage · memory · session states" to the admin's own chat.
4. HTTP server on PORT (default 8000): `GET /health` -> `{ok, version, build?, storage, uptimeSec, rssMb, sessions:[{id,state}]}` and `GET /metrics` -> JSON counters/gauges/problems (`?format=prom` for Prometheus text), both without phone numbers.
5. SIGINT/SIGTERM -> graceful `sessions.stopAll()` then exit; `uncaughtException`/`unhandledRejection` are logged, not fatal.
6. `host.loadFromDir(dist/plugins/)` (dynamic `import()`), memory guard, plan sweep interval (10 min), `ensureControlTenant()`, `sessions.startAll()`.

### 3.2 Multi-tenancy
- One Baileys socket per tenant inside the same process. `MAX_SESSIONS` (default 3) caps sessions; staggered start (`SESSION_START_STAGGER_MS` 4000 ms); the control tenant (number == ADMIN_NUMBER) starts first (`controlFirst`).
- Tenant isolation is by TABLE NAME: `t_<tenantId>_<namespace>` (`tenantStore(tenantId, ns)`); tenant id regex `^[a-z0-9]{2,24}$`. The tenant registry lives in the global table `core_tenants`.
- `TenantContext` (per tenant runtime) is what plugins receive: `getSock()` (live socket getter, throws if offline), `trySock()`, `store(ns)`, `isOwnerJid`, `resolvePn` (LID -> phone), `firstSight` (per-tenant message dedupe), group-metadata cache, sent-message cache (for Baileys `getMessage`), `log`.
- Auth state is stored in the DB per tenant (`dbAuthState.ts`) with STRICT reads (a failed read throws; it never creates fresh creds).
- Memory guard: soft limit (MEM_SOFT_MB 380) stops admitting new sessions; hard limit (MEM_HARD_MB 460) triggers graceful shutdown (exit 1 so the host restarts). Docker sets `NODE_OPTIONS=--max-old-space-size=350`. Target host: ~512 MB RAM. Per-session memory (Stage 9 `scripts/profileMemory.mjs`, unlinked sockets, Node 24 sandbox): base ~186MB (profiler) / ~246MB (full bot), ~14MB per session. Real host reading (user's host, 2026-12-26, `/metrics`): 174.4MB RSS (heap 52.5MB) with 2 linked sessions online of 4, 0 errors/warnings, under the 380MB soft limit (hard 500MB there). Busy sessions still to watch with `/health` `rssMb` and `/metrics`.

### 3.3 Session lifecycle (`src/core/sessionManager.ts`)
- `makeWASocket` options: browser macOS/Chrome, `markOnlineOnConnect:false`, `syncFullHistory:false`, `shouldSyncHistoryMessage:()=>false`, `generateHighQualityLinkPreview:false`, timeouts, `cachedGroupMetadata`, `getMessage`.
- Hardening: `sendPresenceUpdate('available')` is blocked (keeps the owner's phone notifications working); offline presence re-asserted every 60 s; `sendMessage` wrapper remembers sent messages.
- Pairing: on `qr` event (or an 8 s fallback timer) -> `requestPairingCode(number)`; code emitted as `pairingCode` (printed in logs and sent to the admin's chat). Max 3 pair attempts then tenant paused.
- Close handling: loggedOut(401) -> clear auth, status `needs_relink`, halt; connectionReplaced(440) -> stop locally WITHOUT changing stored status (rolling deploys); restartRequired(515) -> reconnect immediately; others -> exponential backoff with jitter (cap 60 s).
- `enforcePlans()` (every 10 min) re-reads each running tenant from the store (fixes a bug where extensions were not seen by live sessions) and halts expired plans (status `expired`).
- Statuses: `pending | active | paused | needs_relink | expired`. Events: `socket, online, closed, pairingCode, halted, released`.

### 3.4 Message pipeline
`messages.upsert` -> per-socket promise chain (strict arrival order per tenant) -> per message 60 s timeout -> per-tenant dedupe `${remoteJid}|${id}` -> `buildIncoming` (unwrap ephemeral/viewOnce; resolve LID sender; flags `fromMe, isOwner, isPlatformAdmin, isGroup, isStatus, isCatchUp, isOwnChat, ownChatId, quotedId, quotedChat, userId, userIds`; helpers `reply`, `replyPrivate`) -> `PluginHost.dispatch`.
- 'notify' always processed; 'append' processed only if from others and newer than CATCH_UP_WINDOW_MS (6 h), flagged `isCatchUp`; own echoes ignored.
- Dispatch: (1) a command if text starts with prefix (default `.`), is registered, and sender has access (`owner` default | `admin` | `anyone`); cooldown per tenant+user+command; commands marked `interactive` run DETACHED so menus never block the pipeline. Unauthorized command text is treated as a normal message (customers never learn commands exist). (2) otherwise each plugin's `onMessage` hook in priority order until one returns `true`.
- Plugin priorities: admin 5, core 10, ingest 20, publish 30, business 35, aicare 40, menu 100 (default). Plugins can add `schedules` (per-tenant timers, staggered, overlap-guarded, skipped offline unless `runWhenOffline`), `onSocket`, `onTenantStart/Stop`. No hot reload (ESM cache).

---------------------------------------------------------------------------
## 4. Folder and file map (working tree; line counts approximate)

Root: `package.json` (v0.6.0), `package-lock.json`, `tsconfig.json`, `.npmrc`, `.env.example`, `.gitignore`, `.dockerignore`, `Dockerfile`, `README.md`, `docs/`, `scripts/`, `src/`.

### src/ (entry + config)
- `index.ts` boot, health, events, shutdown. `cli.ts` (add/list/pause/resume/extend; imports `./config.js` FIRST so `.env` loads before the store). `doctor.ts` pre-flight (`npm run doctor`). `config.ts` env-only config (no secrets/defaults for numbers/keys). `version.ts` (VERSION from package.json, BUILD from KOYEB_GIT_SHA/GIT_SHA/SOURCE_COMMIT).

### src/store/
- `pluginStore.ts` the user's multi-adapter KV store (Mongo/Postgres/MySQL/SQLite/file), PATCHED: keyLocks released; `mutate`/`patch` go through the adapter (a failed read throws, never overwrites); `dbFailure` makes a configured-but-broken DB fatal; logs `[store] using <name> backend`.
- `tenantStore.ts` table-per-tenant wrapper + `assertTenantId`. `tenants.ts` registry (`TenantRecord`, `createTenant`, `patchTenant`, `getTenant`, `listTenants`, `isRunnable`, `digits`).

### src/core/ (engine)
- `sessionManager.ts`, `tenantContext.ts`, `dbAuthState.ts`, `memoryGuard.ts`, `ttlCache.ts`, `jid.ts` (`cleanJid`, `ownIdsOf`, `chatKey` = own chat as 'self' whether addressed by phone or LID).
- `plugin.ts` (Plugin/Command/Schedule/Services types, `definePlugin`), `pluginHost.ts`, `router.ts`, `message.ts` (IncomingMessage).
- `bootstrap.ts` (`ensureControlTenant`, `controlFirst`), `adminNotify.ts` (`notifyAdmin` via control tenant).
- Catalog & vendors: `catalog.ts` (Product, statuses `new|approved|queued|posted|soldout|ignored`, media/message indexes, prune), `vendors.ts` (VendorSource), `render.ts` (`rulesFor`, `renderProduct` = customer-facing caption + price under CURRENT settings), `settings.ts` (TenantSettings + DEFAULT_SETTINGS), `groups.ts` (list my groups via `groupFetchAllParticipating`, cached 5 min, member lists dropped), `groupHints.ts` (counters of priced posts per non-source group).
- Posting: `targets.ts`, `queue.ts` (jobs, meta, per-day stats, sent_index message-id -> product), `publisher.ts` (enqueue, `runOnce`, retries, recovery, `notifyOwner`), `sender.ts` (saved photos first, else download-at-post-time; caps, `makeSender`, `classifySendError`, global media gate), `mediaStore.ts` (v0.9.0: saves the vendor's photos in `media_blobs` at intake, loads them for posting, deletes them when the item is posted/ignored/pruned), `audience.ts` (status audience), `approve.ts`.
- AI care: `ai.ts` (providers + failover + `throughAiGate`), `aicare.ts` (engine `answerInquiry`), `leads.ts` (leads + AI reply log).
- Stage 6: `stock.ts`, `orders.ts`, `orderChat.ts` (order conversation glue), `reports.ts`, `broadcast.ts`.
- Stage 7 (platform business, NOT per tenant): `billing.ts` (payments, `extendPlan`, overview), `reminders.ts` (renewal reminders), `platformJobs.ts` (the one process-wide timer that runs them), `alerts.ts` (`AdminAlerts` throttle + `platformEvents`), `platformStats.ts` (counts per customer), `adminBroadcast.ts` (notice to all customers), `adminNotify.ts` (`notifyAdmin`, `messageCustomer`, `controlSession`). These act through the control tenant's session and read tenant records; they never hold a socket.
- Stage 8: `core/autoApprove.ts` (trusted-vendor decision), `lib/captionTemplate.ts` (header/footer), `lib/schedule.ts` (`nextLocalHour`, `whenText`), `lib/orderFlow.ts` now handles several items (`linesOf`, `shortage`, steps `additem`), person vendors (`kind:'person'`, key `p:<digits>`) read by `fromPerson` in `plugins/ingest.ts`.
- Stage 8d (v0.6.0): `core/imageTools.ts` (`dhash`, `prepareLogo`, `watermarkImage` — sharp), `core/branding.ts` (logo stored in per-tenant table `assets`), `core/mediaDownload.ts` (`PostError`, `downloadMedia`, `throughMediaGate`, test hook `setMediaDownloader`; re-exported by `sender.ts`), `lib/perceptualHash.ts` (`hammingDistance`). Settings gained `watermarkEnabled`; `Product` gained `phash` and `duplicateOf`; new tenant table `phash_index` (both new tables are in `TENANT_NAMESPACES`). v0.9.0 adds `core/mediaStore.ts` and the tenant table `media_blobs` (also in `TENANT_NAMESPACES`). Ingest downloads the first photo of each new post once (behind the gate) for its fingerprint; publisher attaches the logo to `PostPayload.watermark` when the watermark is on and a logo is saved; the sender stamps photos (not videos) before sending. Settings → 🖼️ Logo watermark is option 16 (last). Env: `PHASH_MAX_DISTANCE` (default 8). Native dependency: `sharp` 0.35.6 (exact pin).

### src/lib/ (pure logic, no WhatsApp/DB; unit-testable)
`patterns.ts` (phone/url/handle regex), `priceParser.ts`, `pricingEngine.ts` (resalePrice, tiers, rounding, formatMoney, symbolFor), `captionCleaner.ts`, `albumGrouper.ts`, `stockSignals.ts`, `mediaInfo.ts`, `postingPolicy.ts` (warm-up, quiet hours, gaps, canSendNow), `productSearch.ts`, `replyGuard.ts`, `aiPrompt.ts`, `orderFlow.ts` (order conversation state machine), `tierText.ts` (parse/describe markup bands).

### src/ui/
`menuSession.ts` (numbered USSD-style menus, renderMenu/renderAsk, reply listener), `appUi.ts` (runApp screen engine; nav go/back/stay/replace/exit; askValue/askText/askNumber), `publishScreens.ts`, `aiScreens.ts`, `groupPicker.ts`, `businessScreens.ts` (orders/stock/reports/broadcast/price bands).

### src/plugins/ (auto-loaded)
`core.ts` (.ping .help), `admin.ts` (.admin + admin menu), `menu.ts` (.menu dashboard: home, items, vendors, settings, rounding + spreads other screen maps), `ingest.ts` (vendor posts -> items; .source), `publish.ts` (posting; .target .post), `aicare.ts` (AI care; .ai), `business.ts` (.orders .report; subscribe/STOP; summary + broadcast schedules), `web.ts` (.web: one-time web dashboard login code).

### src/web/ (stage 9 part 2, v0.8.0)
`page.ts` (the whole dashboard as one HTML string: inline CSS/JS, strict CSP, no outside scripts), `api.ts` (`createWeb({sessions})` handles `/dashboard` and `/api/web/*`: `POST /api/web/login`, `GET /api/web/overview|items|orders`, admin-only `GET /api/web/admin/tenants|problems`; bearer token; in-memory login rate limit 10/10min per address). `core/webAuth.ts`: `.web` codes (`core_web_codes`, one per tenant, hashed, 10 min, one use) and sessions (`core_web_sessions`, keyed by sha256(token), 12 h); `clearWebAuth` called by `deleteCustomer.ts`. Env: `METRICS_TOKEN` (guards `/metrics`), `PUBLIC_URL` (shown in `.web` reply), `WEB_DASHBOARD=off`.

### scripts/ (tests; run with `node scripts/<file>`; `npm test` runs them in order after building)
`smoke.mjs` (10 core/store/auth), `smoke2.mjs` (18 router/host/menus), `smoke3.mjs` (16 parsing/ingestion/dashboard/admin), `smoke4.mjs` (17 posting), `smoke5.mjs` (15 extension/AI care), `smoke6.mjs` (7 group picker), `smoke7.mjs` (5 deployment), `smoke8.mjs` (16: price bands, order flow, titles, stock, orders, assistant takes orders), `smoke9.mjs` (15: subscribe/STOP, broadcast engine, reports/summary, dashboard screens). `smoke10` (7 payments/reminders/Billing), `smoke11` (5 alerts/activity/notices), `smoke12` (5 delete-customer & purge scan), `smoke13` (7 auto-approve/set hour/captions), `smoke14` (5 multi-item orders), `smoke15` (5 Status/DM intake), `smoke16` (8 logo watermark/duplicate photos), `smoke17` (5 stage 9: counters + Problems ring, JSON logs, `/metrics` from a child process, admin Problems screen), `smoke18` (3 stage 9 part 2: login codes, `.web`, `/dashboard` page + owner/admin API, `METRICS_TOKEN` in a child process). `npm test` chains all eighteen (179 checks). `scripts/profileMemory.mjs` is not part of `npm test`.

### docs/
`DEPLOY.md` (Koyeb + MongoDB Atlas guide; NOTE user actually hosts on Render, see KNOWN_ISSUES), `PILOT.md` (first-customer checklist).

---------------------------------------------------------------------------
## 5. Data model (per-tenant namespaces; table = `t_<tenant>_<ns>`)

- Global `core_tenants`: TenantRecord `{id, number(digits), label?, status, plan, expiresAt|null, createdAt, sudo[]}`. The control tenant has id `control`, plan `admin`.
- Global `core_web_codes` (key = tenant id: `{tenant, admin, hash, createdAt, expiresAt}`) and `core_web_sessions` (key = sha256(token): `{tenant, admin, createdAt, expiresAt}`) for the web dashboard login (v0.8.0).
- `auth`: Baileys creds + signal keys as BufferJSON strings.
- `settings` key `main`: TenantSettings (see 5.1).
- `vendors` (key chatId): `{chatId, name, markupPercent|null, enabled, addedAt, stripPhrases[]}`.
- `catalog` (key productId): Product `{id, vendorChatId, vendorName, sender, createdAt, updatedAt, status, media[MediaDescriptor], hashes[], rawCaption, parsed[PriceMatch], cost|null, manualPrice|null, needsReview, reposts, priceHistory[], sourceMessageIds[], postedAt?, postError?, stock?, stockSoldOut?}`. MediaDescriptor stores WhatsApp media keys/paths; the photo bytes themselves live in `media_blobs` (v0.9.0), not in the product.
- `media_blobs` (key productId, v0.9.0): `{at, photos:[{i, mimetype, b64}]}` — the vendor's photos saved at intake (images only; total up to `STORED_MEDIA_MB`, default 6 MB per item; base64 so every storage backend works). Posting sends these bytes; the record is deleted when the item becomes `posted`, is ignored, or is pruned from the catalog. Videos and photos too big to save fall back to the WhatsApp link.
- `media_index` (sha -> productId), `msg_index` (vendor message id -> productId), `group_hints`.
- `targets` (key chatId): `{chatId,name,enabled,addedAt}`.
- `queue` (PostJob `{id, productId, target:{type:'group',jid,name}|{type:'status'}, state pending|sending|done|failed|skipped, attempts, notBefore, createdAt, startedAt?, finishedAt?, error?, sentIds?}`), `post_meta` (`{nextSendAt, pausedUntil, consecutiveFailures, lastSentAt}`), `post_stats` (`day:YYYY-MM-DD` -> `{sent}`), `sent_index` (messageId -> `{productId, jid, at}`; used to map customer replies to products), `audience` (jid -> last seen).
- AI: `leads` (Lead `{id, customerId, customerName, phone, chatId, kind order|human|question|media|bargain, text, productId, productTitle, at, done}`), `ai_log` (ring of 50), `ai_stats` (`day:` -> `{n}`), `ai_chats` (paused chats).
- Stage 6: `orders` (Order `{id, number(#1001+), customerId, customerName, phone, chatId, lines[{productId,title,qty,unitPrice}], subtotal, deliveryFee, total, address, note, status pending|paid|delivered|cancelled, source ai|manual, createdAt, updatedAt, paidAt, deliveredAt, cancelledAt}`), `order_meta` (`seq`), `report_meta` (`lastDay`), `subscribers` (jid -> `{jid,name,phone,at}`), `bcast_jobs`, `bcast_meta`, `bcast_stats`.
- Doctor scratch table `core_doctor`.

### 5.1 TenantSettings defaults (src/core/settings.ts)
brandName '', contactLine '', markupPercent 0, priceTiers [], roundingStep 100 (round UP), currencySymbol '₦', postingEnabled true, postToStatus false, dailyCap 40, gapMinSec 45, gapMaxSec 120, quietStart 23, quietEnd 6, aiMode 'off', aiReplyInGroups true, aiReplyToStatus true, aiAwayDelaySec 90, aiOwnerQuietMin 30, aiDailyCap 150, hoursStart 8, hoursEnd 21, shopInfo '', aiInstructions '', aiTakeOrders true, deliveryFee 0, paymentInfo '', orderUpdates true, summaryEnabled true, summaryHour 20, broadcastEnabled false, broadcastDailyCap 50.

---------------------------------------------------------------------------
## 6. Core flows

### 6.1 Onboarding
Set ADMIN_NUMBER -> first boot creates tenant `control` (status pending) -> pairing code printed in logs -> admin links it -> `.admin` menu / `.admin add <id> <number> "<label>" <trialDays>` creates a customer and starts its session -> pairing code arrives in the admin's own chat -> forward it to the customer who links under Linked devices.

### 6.2 Plans
`extendCustomer`: active plan -> add days on top of `expiresAt`; expired plan -> restarts from NOW (+N days); an expired tenant is switched to `active` and its session started immediately; paused tenants stay paused. `.admin pause` refuses the control tenant.

### 6.3 Ingestion -> items
Vendor group registered (picker or `.source add [name]`) -> messages in that group from others are grouped by sender (AlbumGrouper: quiet 20 s, burst 8 s, split on a differently-captioned photo / photo right after a caption text, album header closes early, caps) -> `processGroup`: text-only quoted "sold out/restock" updates stock status; same media sha re-post updates the item (price history); else new Product (status `new`; `needsReview` if no/low-confidence price) and its photos are saved to `media_blobs` (the first photo's bytes from the fingerprint download are reused; a re-post refreshes `media` and the saved photos). Price = `pickPrimary(parsePrices(caption))`. Customer-facing text = `renderProduct` (cleanCaption removes vendor phones/links/handles/promo lines/"wholesale" labels/old prices, replaces EVERY price with the reseller's price, appends contact line).

### 6.4 Pricing
`rulesFor(settings, vendor)`: vendor.markupPercent (if set) > priceTiers > flat markupPercent. `resalePrice`: tier percent (first tier with cost <= upTo; `upTo:null` = and above; no matching tier -> flat markup) + fixedAdd, minMargin, round UP to `roundingStep`, never below cost. Foreign-currency prices ($, GH₵...) ignore tiers and rounding. Price bands parse from text via `tierText.ts` (see DEVELOPMENT_DECISIONS D-22).

### 6.5 Posting
Approve -> `enqueueProduct` creates a job per enabled target group (+1 status job if `postToStatus`) -> `runOnce` every 5 s per tenant: one job at a time; policy `canSendNow` (kill switch, cooldown after rate-limit, quiet hours, daily limit with WARM-UP 10/day +10/day capped by dailyCap, random gap) -> sender uses the saved photo bytes from `media_blobs` first (v0.9.0) and only downloads from WhatsApp when nothing was saved (videos, too-big photos, old items); one at a time across ALL tenants (global gate), up to MAX_MEDIA_PER_POST (6), caption on first; status = first media only, caption <= 600, audience = DM senders + announced contacts + members of target groups (cap STATUS_AUDIENCE_MAX 800). Job saved as `sending` BEFORE sending; a crash leaves it `failed` (never silently re-sent). Errors (v0.8.1): transient -> retry with back-off (2 min, 10 min; 3 tries in all), after the 3rd failure the job leaves the queue (`skipped`) + owner notice, 3 consecutive -> pause 1 h; rate-limit -> pause 2 h + owner alert; permanent (photo/video gone from WhatsApp incl. Baileys `Failed to fetch stream`, 403/404/410, refused group, too large) -> job leaves the queue at once (`skipped`) + owner notice. The reason stays on the item (`postError`). Only a crash-interrupted send stays `failed` (`recoverStale`) for the owner to check. Sold-out/ignored items and removed targets are skipped. Sent message ids recorded in `sent_index`.

### 6.6 AI customer care (`aicare` plugin + `core/aicare.ts`)
Triggers: DMs (mode `away` waits aiAwayDelaySec unless closed hours/`always`; stays quiet while the owner types, quiet window aiOwnerQuietMin; after hand-off stays quiet 2 h), quoted replies to bot posts in target groups (public, quoted, capped), replies to status (matched via sent_index). Never in vendor groups, never to owner/sudo, stale catch-up messages ignored (AI_MAX_MESSAGE_AGE_MIN 30).
Engine order: caps (daily aiDailyCap, per-customer hourly AI_CUSTOMER_HOURLY_CAP now 20) -> no-reply text ("ok/thanks/emoji", but NOT mid-order) -> find item (quoted post > search by words > last item in memory) -> media => lead -> needsHuman => lead -> (group + order intent => DM link) -> order conversation (private chats, `aiTakeOrders`) -> order intent/affirmative-after-offer/bargain => hand-off (lead + private notice with wa.me link) -> model call with ONLY item facts + shop info + hours (vendor name/cost never included) -> `replyGuard` (blocks invented prices (allowed = item price x1..50 + shop-info amounts), vendor/wholesale words, "as an AI", empty/long) -> anything doubtful becomes a safe hold message + lead. `[HANDOFF]` token from the model also hands over.

### 6.7 Order conversation (🚧 Stage 6; pure state machine `lib/orderFlow.ts`, glue `core/orderChat.ts`)
Private chats only (group -> "message us directly: wa.me/<owner number>"). Steps: quantity -> name ("ok" uses WhatsApp name) -> address (or "pickup") -> summary -> "yes". Cancel words at any step; 2 unusable answers -> hand-off lead; side questions (contain "?") are answered normally by the AI then a "↩️ Still want to order…" nudge is appended; stock limit respected; drafts in memory 30 min; owner typing in the chat drops the draft. Confirm -> `placeOrder` (reserves stock atomically; rolls back on failure) -> order #N saved, owner notified privately, customer gets confirmation (+ `paymentInfo` if set). Sold-out/gave-up cases create leads.

### 6.8 Stock (🚧) / Reports (🚧) / Broadcast (🚧)
- Stock: `Product.stock` null = untracked; reserve/release atomic via store `mutate`; 0 => `status:'soldout'` + `stockSoldOut:true`; more stock/cancel restores to `posted`.
- Reports: `gatherReport(today|week)`, `formatReport`, evening summary (`maybeSendSummary`, after summaryHour, once per local day, only if something happened), `.report`.
- Broadcast: opt-in only ("subscribe"), "STOP" always honoured; `createBroadcast` queues one job per subscriber; `broadcastTick` one message at a time (30–90 s gap, own daily cap with warm-up, quiet hours, kill switch shared with posting, rate-limit pause shared); every message ends with the unsubscribe line.

---------------------------------------------------------------------------
## 7. UI system (numbered menus)

- `menuSession.ts`: USSD-style menu text (title, subtitle, `┄` divider, keycap digits `1️⃣`, option descriptions, "↩️ Reply to this message with a number", `0️⃣ Cancel/Close ⏳ Expires in N mins`). A reply works by swipe-reply (quoted) OR typing the number in the same chat; nudge on invalid numbers; the OWNER'S OWN messages count; chat identity uses `chatKey` (own chat matches whether addressed by phone or LID). Free-text questions (`renderAsk`) accept a swipe-reply or typing in the same chat; "cancel" aborts.
- `appUi.ts` `runApp(app, screens, start, {startParams})`: screens `{view(app, params), select(value, app, params) -> Nav}`; built-in "Back" option; one live app per tenant+chat (a new session closes the old one and any open question); 60-step cap.
- All owner-facing menus/commands open in the owner's OWN chat even if typed in a group; admin/dashboard output uses `replyPrivate` so it never lands in a group.
- Home menu numbering (current working tree): 1 Items, 2 Orders, 3 Posting, 4 AI customer care, 5 Vendor groups, 6 Shop tools, 7 Settings, 8 Refresh. Settings: 1 Brand, 2 Contact line, 3 Markup, 4 Rounding, 5 Currency, 6 Price bands, 7 Delivery fee, 8 Payment details, 9 Order updates, 10 Daily summary, 11 Summary hour. AI screen: 1 Mode, 2 Groups, 3 Status, 4 Timing, 5 Shop info, 6 Style notes, 7 Leads, 8 Recent replies, 9 Test it, 10 Take orders, 11 Answers (on/off). Tests depend on this numbering: changing it requires updating `scripts/smoke2..6.mjs`.
- Screen names: home items item vendors vendor settings rounding posting targets target queue limits approveall ai aimode aitiming leads lead ailog pickgroups orders order ordercancel neworder shop stock stockitem reports report broadcast subscribers subscriber bcpreview tiers; admin menu: home customers customer system.

---------------------------------------------------------------------------
## 8. Commands (prefix `.`)
`.ping`, `.help`/`.commands` (core, owner) · `.web` (owner: one-time web dashboard login code) · `.menu`/`.dashboard` (owner, interactive) · `.admin` [menu | add <id> <number> [label] [days] | list | status | problems | pause|resume|restart <id> | extend <id> <days>] (platform admin = owner of control tenant only, interactive) · `.source add [name] | remove | list` · `.target add [name] | remove | list` · `.post stop|pause|start|resume|status|retry` · `.ai on|away|always|off|status|pause|resume|test <question>` · `.orders` (interactive, 🚧) · `.report [today|week]` (🚧). CLI: `npm run cli -- add|list|pause|resume|extend ...`; `npm run doctor`.

---------------------------------------------------------------------------
## 9. Environment variables (see `.env.example`; stage-6 ones marked)
Storage: MONGO_URL, POSTGRES_URL, MYSQL_URL, DB_URL (SQLite path), ALLOW_FILE_FALLBACK. Core: ADMIN_NUMBER, PORT (8000), PREFIX ('.'), TIMEZONE ('Africa/Lagos'), LOG_LEVEL ('silent', Baileys only), LOG_FORMAT ('text'|'json'), MENU_DEBUG. Capacity: MAX_SESSIONS (3), SESSION_START_STAGGER_MS (4000), MEM_SOFT_MB (380), MEM_HARD_MB (460), ALLOW_ONLINE_PRESENCE, OFFLINE_REASSERT_MS (60000), COMMAND_COOLDOWN_MS (1000), CATCH_UP_WINDOW_MS (6 h). Vendor posts: ALBUM_QUIET_MS (20000), ALBUM_BURST_MS (8000). Posting: PUBLISH_TICK_MS (5000), MAX_MEDIA_PER_POST (6), MAX_IMAGE_MB (10), MAX_VIDEO_MB (25), STORED_MEDIA_MB (6), STATUS_AUDIENCE_MAX (800). AI: AI_BASE_URL, AI_API_KEY, AI_MODEL, GROQ_API_KEY, GROQ_MODEL, GEMINI_API_KEY, GEMINI_MODEL, AI_MAX_CONCURRENT (2), AI_CUSTOMER_HOURLY_CAP (20), AI_GROUP_PER_10_MIN (6), AI_MAX_MESSAGE_AGE_MIN (30), AI_SETTINGS_CACHE_MS (5000). Stage 6: BROADCAST_GAP_MIN_SEC (30), BROADCAST_GAP_MAX_SEC (90) (now in .env.example). Build info: KOYEB_GIT_SHA / GIT_SHA / SOURCE_COMMIT. Tests only: DOTENV_CONFIG_PATH, AI_SETTINGS_CACHE_MS.

---------------------------------------------------------------------------
## 10. Deployment architecture
- `Dockerfile`: 2-stage; build: `npm ci --omit=optional`, `npm run build`, `npm prune --omit=dev --omit=optional`; runtime: node:22-bookworm-slim, `NODE_ENV=production PORT=8000 NODE_OPTIONS=--max-old-space-size=350`, non-root `node` user, HEALTHCHECK on `/health`, `CMD ["node","dist/index.js"]`. ⚠️ The image itself was NEVER built (no Docker in the build sandbox); each step was simulated manually.
- MUST run exactly ONE instance (two processes sharing a WhatsApp login kick each other out). Rolling deploys overlap briefly; the old instance stops the taken-over session without changing stored status.
- Production storage must be MongoDB (or Postgres): local files vanish on redeploy. The user reports running on Render with MongoDB 🟡 (docs were written for Koyeb + Atlas).
- `npm run doctor` pre-flight; `/health` and `/metrics` for monitoring; Admin → 🩺 Problems / `.admin problems` and `🟢 Bot online` message after each deploy.

---------------------------------------------------------------------------
## 11. Testing architecture
- All tests use fake sockets (EventEmitter-based) + the local JSON store in `./data` (deleted at start), refuse to run if any DB URL env var is set, and set `DOTENV_CONFIG_PATH=/nonexistent.env` so a real `.env` is never loaded.
- Real Baileys event emitter (`makeEventBuffer`) was used once to confirm `ev.off` exists and to reproduce the LID bug.
- Tests use strict waits (`must(...)` throws on timeout); the bot's per-command cooldowns require `sleep` between repeated commands in tests.
- Known test fragility: Home/Settings/AI menu numbering; command cooldowns; the shared `./data` registry across sections inside one script (tenant order in lists).
