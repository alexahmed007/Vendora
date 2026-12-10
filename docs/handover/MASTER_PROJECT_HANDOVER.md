# MASTER PROJECT HANDOVER — Reseller Bot

Prepared 2026-11-29 from the full conversation history and a fresh verification run of the working tree. Read this file first, then `CURRENT_PROJECT_STATUS.md`, `ARCHITECTURE.md`, `DEVELOPMENT_DECISIONS.md`, `KNOWN_ISSUES.md`, `DEVELOPMENT_ROADMAP.md`, `MASTER_TODO.md`, `NEXT_STAGE_IMPLEMENTATION_GUIDE.md`. Status legend: ✅ verified by automated tests (fake WhatsApp) · 🟡 user-reported · ⚠️ unverified on real systems · 🚧 in progress · 📋 planned/proposed · ❓ uncertain.

---------------------------------------------------------------------------
## PART 1 — Project identity and vision

- **Name:** no final product name chosen ❓. Working names: npm package `reseller-bot`; sandbox folder `reseller-core`; the user's repo/Codespace folder is `/workspaces/Vendora` (so "Vendora" is at least the repo name; unconfirmed as the product name). A list of candidate product names was offered (PlugPost, StockRelay, Oja, Jara, Hustlr, Repostly, ResellKit, DropLine, Vendo, Mirra, Flipr) — no decision.
- **Owner/user:** Alex (platform owner and developer of the MEGA-MDX WhatsApp bot; works in ESM TypeScript; also has a day job). Nigerian market. He wants to run this as a paid service for many resellers.
- **Original pitch (verbatim intent):** "People resell products from wholesale vendors by reposting items the vendors share in their WhatsApp groups to their own groups. They keep the photos or other media and captions, edit the price, and add their own prices. Doing this manually takes a lot of time… They also have to post the items to their WhatsApp status. Automate these tasks. A button-based menu with a beautiful, modern UI to adjust settings and other options. Rich and useful features such as AI customer care that automatically responds to people who comment or ask about a particular product, replies to direct messages when the user is offline, and other useful tools."
- **Business motivation:** a woman who runs a reseller business loved the idea and promised to pay; Alex wants to serve other resellers too (multi-tenant service). A first customer has been paired on his Render + MongoDB deployment (🟡).
- **Users:** (1) platform owner/admin (Alex) — manages tenants through `.admin`; (2) resellers (tenants) — configure via `.menu` in their own chat; (3) the resellers' customers (buyers) — interact only in plain chat with the AI assistant / the owner.
- **Core functionality (final intended product):** vendor-group ingestion -> price parsing -> repricing (flat markup, price bands, per-vendor override, rounding) -> caption cleaning (remove vendor contact info, add reseller contact line) -> approval -> slow, safe posting to the reseller's groups and status -> AI customer care grounded in the catalog (DMs, group replies, status replies) with hand-offs to the owner -> orders, stock, reports, broadcast list -> admin tooling (customers, plans, expiry, onboarding) -> deployable on a ~512 MB host with MongoDB.
- **Key constraints:** the bot IS the reseller's own WhatsApp account (linked device, unofficial Baileys library → ban risk is real and mitigated, not eliminated); target RAM ~500 MB; Africa/Lagos; owner interacts by typing numbers (no buttons); vendors lock their groups; only ONE running instance; no secrets in the repo.

---------------------------------------------------------------------------
## PART 2 — Architecture
See `ARCHITECTURE.md` (full detail: stack, process model, file map, data model, flows, UI system, commands, env vars, deployment, testing).

---------------------------------------------------------------------------
## PART 3 — Development stage history (reconstructed)

Dates are approximate (the conversation spanned ~Nov 22–29, 2026). "Deliverable" = ZIP given to the user. Test counts are checks in `scripts/smoke*.mjs` at that time (fake sockets only).

### Stage 0 — Analysis, planning and old-code audit (✅ complete)
- Analysed the idea: risks (WhatsApp bans, vendor captions with phone numbers/links, album grouping, price parsing, dedupe/sold-out), improvements (catalog, reply mapping message-id→product, approval mode, offline DM care, orders/CRM/stock/reports/broadcast), UI plan.
- Decided multi-tenant single process (vs one deployment per customer); 500 MB RAM feasibility (estimates: 2–4 sessions); fresh repo reusing old architecture.
- User uploaded old MEGA-MDX files (bank.ts, buttonSession.ts, index.ts, package.json, tsconfig.json, Dockerfile, contactUtil.ts, commandHandler.ts, pluginBus.ts, pluginStore.ts, pluginLoader.ts, resolveTarget.ts, session.ts, autostatus.ts, chatbot.ts, later bankUi.ts, isOwner.ts, lightweight_store.ts, messageHandler.ts, myfunc.ts, myfunc2.ts, config.ts). Audit findings: everything single-tenant (global sock/store/cooldowns/dedupe), `messages[0]` only, `require()` plugin loader, `dispatchMessage` never called, RSS watchdog exit, `--gc-interval=100` debug flag, `--max-old-space-size=512` above a 500 MB host, `keyLocks` leak, `mutate()` overwriting after a failed read, hard-coded API keys in config.ts, global message-id dedupe bug.

### Stage 1 — Multi-tenant core (✅ verified with fakes; ⚠️ not on a real phone at the time)
Objective: one process, one session per tenant. Built: `config.ts`, `ttlCache.ts`, patched `pluginStore.ts` (3 safety patches), `tenantStore.ts` (table-per-tenant), `tenants.ts`, `dbAuthState.ts`, `tenantContext.ts`, `sessionManager.ts`, `memoryGuard.ts`, `index.ts` (health + dev ping), `cli.ts`, README. Tests: `smoke.mjs` 10 checks (isolation, locking, Buffer round-trips, DB-failure behavior, per-tenant dedupe…); boot with unreachable WhatsApp (backoff). Deliverable: `reseller-core-stage1.zip`.

### Stage 2 — Router, plugin host, menu engine, admin, dashboard v1 (✅ fakes; user partially verified)
Built: `plugin.ts`, `message.ts`, `router.ts`, `pluginHost.ts`, `jid.ts`, `settings.ts`, `adminNotify.ts`, `bootstrap`-less admin plugin (`.admin add/list/status/pause/resume/extend/restart`), `menu.ts` (Home + Settings), `appUi.ts` (`runApp`), `buttonSession.ts` (ported from the old bot with numbered fallback), `core.ts` plugin (.ping/.help). Tests `smoke2.mjs` 14 checks. Deliverable `reseller-core-stage2.zip`.
- **2.1** (user: "waiting for the pairing code, saw nothing"): boot logs now say "no tenants yet", connection steps, 8 s pairing fallback timer.
- **2.2** (user: CLI said tenant exists but bot said none): CLI now imports `config.ts` first so `.env` is loaded; `[store] using <backend>` log; tests ignore `.env`; smoke scripts guard against DB env.
- **2.3** (user tested `.menu` in a group: buttons froze; personal chat numbered menu was fast): menus numbered whenever the owner answers; `.menu`/`.admin` open in own chat; admin replies private; MENU_DEBUG. Tests: smoke2 17 checks. Deliverables `stage2.1/2.2/2.3.zip`. 🟡 user confirmed pairing works and personal-chat numbered menu is fast.

### Stage 3 — Vendor ingestion, price/caption engine, dashboard v2, admin menu (✅ fakes; ⚠️ real posts)
Built (pure `src/lib`): `patterns`, `priceParser`, `pricingEngine`, `captionCleaner`, `albumGrouper`, `stockSignals`, `mediaInfo`; (`src/core`): `catalog`, `vendors`, `render`, settings additions; plugins `ingest.ts` (+`.source`), `menu.ts` (Items, Vendor groups, Settings), `admin.ts` as a NUMBERED MENU (Customers, Add customer, System), `replace` navigation. Tests `smoke3.mjs` 15 checks. Deliverable `reseller-core-stage3.zip`.
- **3.1** (user shared screenshots of real vendor captions): dot-thousands `8.000`, grouped numbers `8,000`, "name + price at end of line", model codes ignored (`Ssk50`, `A54`, `128GB`); bulk-forwarded products (1 s apart) must split (captioned photo with a different caption / photo right after caption text / long pause); fixtures from the screenshots; 16 checks. Deliverable `reseller-core-stage3.1.zip`.

### Stage 4 — Posting (✅ fakes; ⚠️ never confirmed on a real phone)
Built: `lib/postingPolicy.ts`, `core/queue.ts`, `publisher.ts`, `sender.ts`, `targets.ts`, `audience.ts`, `approve.ts`, `plugins/publish.ts` (`.target`, `.post`), `ui/publishScreens.ts` (Posting screens, bulk "Approve all"). Tests `smoke4.mjs` 17 checks. Deliverable `reseller-core-stage4.zip`. User later wrote that he hadn't tried stage 4 yet.
- **4.1** (user uploaded his `menuSession.ts` and reported that typed names/"cancel" prompts did not respond in 3.1): adopted his USSD menu look (`menuSession.ts`), removed buttons/`gifted-btns`; fixed free-text prompts for LID-addressed own chat (`chatKey`, swipe-reply matching, diagnostics); interactive commands detached; one live menu per chat; reopening `.menu` replaces the old session; suite totals 61 checks. Deliverable `reseller-core-stage4.1.zip`. ⚠️ user did not confirm the typing fix.

### Stage 5 — AI customer care + plan extension (✅ fakes; ⚠️ real model never exercised)
Built: `lib/productSearch.ts`, `replyGuard.ts`, `aiPrompt.ts`; `core/ai.ts` (providers, failover, concurrency gate), `aicare.ts`, `leads.ts`; `plugins/aicare.ts` (`.ai`), `ui/aiScreens.ts` (mode, groups/status toggles, timing, shop info, style notes, leads, recent replies, test). Plan extension (D-06) + `enforcePlans` live-expiry bug fix. Tests `smoke5.mjs` 14 checks (suite 75). Deliverable `reseller-core-stage5.zip`.
- **5.1** (user: ADMIN_NUMBER alone did not create the admin account): `core/bootstrap.ts` `ensureControlTenant` + `controlFirst`; accepts `+234 801 234 5678` formatting; idempotent; never overwrites a different `control`. Deliverable `reseller-core-stage5.1.zip` (76 checks).
- **5.2** (user: >95% of vendor groups are locked, resellers can't type `.source add` there): `core/groups.ts` (list groups, `announce`/admin detection incl. LID), `core/groupHints.ts`, `ui/groupPicker.ts` (numbered picker with search, paging, 🔒 first, hints), `.source add [name]` / `.target add [name]` from any chat, picker entries on the Vendor groups / Groups-to-post-to screens. `smoke6.mjs` 7 checks (83). Deliverable `reseller-core-stage5.2.zip`.

### Deploy Kit — v0.2.0 (✅ steps simulated; ⚠️ Docker image never built)
Built: `Dockerfile` (2-stage, node:22-bookworm-slim, no native modules, non-root, healthcheck, 350 MB heap), `.dockerignore`, `.gitignore`, `.npmrc`, `package-lock.json`, `src/doctor.ts` (`npm run doctor`), `src/version.ts`, fail-fast storage + `index.ts` early check, mongoose/pg moved to dependencies, taken-over-session (440) fix, `/health` extras, "🟢 Bot online" admin notice, `docs/DEPLOY.md` (Koyeb + Atlas), `docs/PILOT.md`. `smoke7.mjs` 5 checks (total 88). Deliverable `reseller-core-deploykit.zip` (LATEST VERIFIED RELEASE). After it the user said he had been running on Render with MongoDB and a customer is paired, and asked to go to Stage 6.

### Stage 6 — Orders & business tools (✅ COMPLETE 2026-12-07, v0.3.0, `reseller-core-stage6.zip`; the text below is the pre-completion description, see CURRENT_PROJECT_STATUS.md)
Approved scope: order capture, order lifecycle, stock counts, daily/weekly summary, broadcast list (opt-in) + the client's price bands (added mid-stage at the user's request).
- ✅ Price bands: `lib/tierText.ts`, `TenantSettings.priceTiers`, `render.rulesFor`, Settings → Price bands screen (set/try/clear). Test coverage: smoke8 part A (passes).
- ✅ Order conversation state machine `lib/orderFlow.ts` (smoke8 part B passes).
- 🚧 Written, compiling, NOT yet tested: `core/stock.ts` (test part C in smoke8 hits a wrong expectation first), `core/orders.ts`, `core/orderChat.ts` + integration in `core/aicare.ts`/`plugins/aicare.ts`, `core/reports.ts`, `core/broadcast.ts`, `plugins/business.ts`, `ui/businessScreens.ts`, Home/Settings/AI-screen changes, `Product.stock/stockSoldOut`, new settings fields, config keys.
- Not started: tests for the assistant taking orders, dashboard flows, reports, broadcast, settings screens; docs/README updates; version bump; ZIP.

---------------------------------------------------------------------------
## PART 4 — Exact current position

- Latest completed stage: **Deploy Kit (v0.2.0)**; latest verified deliverable `reseller-core-deploykit.zip` (88 passing checks, fakes only).
- Last thing produced before the handover request: the working-tree snapshot after Stage 6 coding + part of its tests (this handover creates `reseller-core-stage6-wip.zip` from it).
- Immediately before the handover: finished price bands (user's client request), wired order conversation + business plugin + screens, renumbered Home (Items 1, Orders 2, Posting 3, AI 4, Vendors 5, Shop tools 6, Settings 7) and fixed older suites to match (all green), then began `scripts/smoke8.mjs`: part A (bands) and B (order flow) pass; part C failed on a wrong expectation (KI-01). The assistant then received the handover request and verified: tsc clean; smoke..smoke7 pass; smoke8 fails at KI-01.
- What should happen next: finish Stage 6 per `NEXT_STAGE_IMPLEMENTATION_GUIDE.md`. Do not assume the last discussed feature (broadcast/orders UI) works.

---------------------------------------------------------------------------
## PART 5/6 — Roadmap and TODO
See `DEVELOPMENT_ROADMAP.md` and `MASTER_TODO.md`.

## PART 7/8 — Decisions, rules, known issues
See `DEVELOPMENT_DECISIONS.md` and `KNOWN_ISSUES.md`.

---------------------------------------------------------------------------
## PART 9 — Important files
- Source: see the folder map in `ARCHITECTURE.md` §4.
- Project docs inside the code ZIPs: `README.md` (usage, commands, behaviors), `docs/DEPLOY.md` (Koyeb+Atlas; user is on Render), `docs/PILOT.md` (first-customer checklist), `.env.example`.
- Handover docs (this package): 00_README_HANDOVER_INDEX, MASTER_PROJECT_HANDOVER, DEVELOPMENT_ROADMAP, MASTER_TODO, ARCHITECTURE, DEVELOPMENT_DECISIONS, KNOWN_ISSUES, CURRENT_PROJECT_STATUS, NEXT_STAGE_IMPLEMENTATION_GUIDE, NEW_CHAT_CONTINUATION_PROMPT. Keep them with the latest code ZIP and update them after each stage.

---------------------------------------------------------------------------
## PART 11 — Accuracy and completeness audit (self-check)

- Omitted planned features? The original pitch items are all represented (ingest, reprice, post to groups+status, menu UI, AI customer care incl. offline DM replies, "other tools" = orders/stock/reports/broadcast). Ideas the assistant floated and that are NOT built are listed in the roadmap backlog: auto-approve for trusted vendors, import from vendors' statuses and DMs, logo watermark, perceptual-hash dedupe, renewal reminders, billing, admin analytics/logs/backups, self-serve onboarding, terms/ban-risk disclosure, `.admin` broadcast, optional web dashboard, per-tenant plugin enable flags, sharding. Their stage numbering (7/8) is the assistant's proposal.
- Corrections preserved? Yes: DEVELOPMENT_DECISIONS §D (C-01…C-14) and §E.
- Completed vs incomplete marked honestly? Stage 6 is marked in-progress and unverified; stages 1–5.2/Deploy Kit are verified ONLY with simulated WhatsApp, with real-world results limited to what the user reported (pairing, a fast personal-chat menu, Render+Mongo with a paired customer).
- Integrations: Baileys, MongoDB/Postgres, Groq/Gemini/OpenAI-compatible AI — all covered. Deployment requirements: Docker, doctor, health, single instance, Mongo, env vars — covered; Render specifics not documented (❓).
- Original architecture changed? The architecture follows the user's MEGA-MDX pattern (plugins, `createStore`, numbered menus, `lib/` pure logic) with deliberate multi-tenant changes (D-11…D-21).
- Uncertain points (explicitly labeled throughout): product name; hosting platform details; whether the LID typing fix worked; real-world posting/AI/status behavior; Docker build; pilot results; the exact set and order of post-Stage-6 stages.
- Could a new conversation continue without this one? Yes if it receives (a) `reseller-core-stage6-wip.zip` (source of truth for the working tree) and ideally `reseller-core-deploykit.zip`, and (b) these docs. The sandbox used here does NOT persist to the new chat.
- Known gaps in this handover: exact timestamps of each stage; verbatim text of every assistant message; the old MEGA-MDX source (the user must keep/upload it again if the new chat needs it).
