# KNOWN ISSUES, RISKS AND UNRESOLVED QUESTIONS (as of 2026-11-29)

Nothing here is invented to look complete. Items marked ❓ are uncertain; items marked ⚠️ are unverified on real systems.

## 1. Concrete open defects (in the working tree)
- **KI-01 (test bug, not product bug)** `scripts/smoke8.mjs`, part C (stock test), the first `lowStock` assertion expects `[]` but the correct value is `[1]`: after the sequence in that test, item `a` holds stock 1, and `lowStock(threshold=2)` rightly lists it. FIX: change `assert.deepEqual((await stock.lowStock(ctx)).map((x) => x.stock), [])` to expect `[1]`. The later assertion (`[2]` after `setStock(a,2)`) is correct. Everything after this line in smoke8 (the rest of part C: orders test) has NEVER RUN.
- **KI-02** `smoke8.mjs` is incomplete (parts A, B pass; C fails at KI-01; part D "assistant takes orders" and a second file `smoke9.mjs` for the dashboard/reports/broadcast/settings are NOT written). `package.json` `test` script does not include smoke8/9.
- **KI-03** Stage 6 code has NO automated tests yet for: `orderChat.ts` integration with `aicare.ts`, `businessScreens.ts` (orders/new order/stock/reports/broadcast/subscribers/tiers screens), `reports.ts`, `broadcast.ts`, the `business` plugin (subscribe/STOP, schedules, `.orders`, `.report`), Settings additions (delivery fee, payment details, order updates, summary toggles/hour), the AI screen "Take orders" toggle. It type-checks and the 7 older suites pass, but behavior is unproven.
- **KI-04** Documentation not updated for Stage 6: `README.md` (still describes the pre-stage-6 Home layout, no `.orders`/`.report`, no price bands/orders/stock/broadcast), `.env.example` (missing `BROADCAST_GAP_MIN_SEC`, `BROADCAST_GAP_MAX_SEC`), `docs/DEPLOY.md`/`PILOT.md`. Version still `0.2.0`.
- **KI-05** The last delivered ZIP (`reseller-core-deploykit.zip`, v0.2.0) does NOT contain Stage 6 or the price-band feature. They exist only in the working tree snapshot `reseller-core-stage6-wip.zip` (provided with this handover).
- **KI-06** `scripts/smoke5.mjs` helper `shop()` pins `aiTakeOrders:false` and sets env `AI_CUSTOMER_HOURLY_CAP=4`; the default of `aiCustomerHourlyCap` was changed 10 -> 20 for the order wizard. Order-taking behavior must be tested in the new suite with `aiTakeOrders:true`.

## 2. Design quirks / unresolved design decisions
- **KI-07 Stepped price bands are non-monotonic at band edges.** With the client's table and round-up-to-₦100: cost ₦7,000 -> ₦9,100 but cost ₦7,100 -> ₦8,900 (a more expensive vendor item sells for less). Similar but milder at other edges (12,000 -> 15,000; 12,100 -> 15,100 OK). Also prices between bands (7,001–7,099; 12,001–12,099; 19,001–19,999) use the NEXT band (lower %). NOT yet raised with the client. Options: keep as is; "marginal/tax-bracket" mode (monotonic); or move edge costs. ❓ needs the user/client's decision.
- **KI-08** Stock is reserved at order CREATION (pending), not at payment. Alternative (reserve at paid) not discussed. ❓
- **KI-09** `paymentInfo` is auto-sent to the customer after an order is confirmed whenever it is set (even before the owner confirms availability). Default empty. ❓ whether to require owner approval first.
- **KI-10** Order drafts (in-progress conversations) live in memory (30 min TTL) and are lost on restart.
- **KI-11** Orders are never pruned; catalog (30 days / 1500 items), jobs, leads (30 d), broadcast jobs (7 d) are pruned.
- **KI-12** `getAll()` full-table scans are used for catalog, orders, leads, jobs, subscribers (fine at pilot scale, not at large scale).
- **KI-13** Default broadcast/summary settings (summary ON at 20:00; broadcast OFF; cap 50/day) were chosen by the assistant, not reviewed.
- **KI-14** Status posting audience is a best-effort reconstruction (WhatsApp gives linked devices no address book). Visibility to contacts is ⚠️ UNVERIFIED.
- **KI-15** Product/brand NAME is undecided (a name list was suggested: PlugPost, StockRelay, Oja, Jara, Hustlr, Repostly, ResellKit, DropLine, Vendo, Mirra, Flipr; the user's repo/Codespace folder is `/workspaces/Vendora`; no decision recorded).
- **KI-16** Billing/subscription pricing model for the service is undiscussed (plan field exists on tenants: `trial`, `admin`; expiry enforced; no payment tracking).

## 3. Unverified on real WhatsApp / real infrastructure (⚠️)
Everything below was tested only with simulated messages unless stated.
1. 🟡 User-reported working: pairing a customer, running on Render with MongoDB (Nov 29), numbered menus in the personal chat felt fast (earlier). No details were given.
2. ⚠️ Typed answers to prompts after the LID fix (C-03): the root cause is an inference; the user has not confirmed the fix.
3. ⚠️ Real vendor message shapes: album header (`albumMessage`), `fileSha256` presence, forwarded flags, caption variants beyond the 4 screenshots. Price parsing accuracy on real posts.
4. ⚠️ Posting: media download from stored descriptors (URL expiry ~ unknown), re-sending photos/videos, captions, ordering, pacing tolerated by WhatsApp, status posts being visible (statusJidList behavior), ban/rate-limit behavior.
5. ⚠️ Group-reply detection (customer quoting a bot post) and status-reply detection (`contextInfo.remoteJid === 'status@broadcast'`).
6. ⚠️ AI: real model output quality, default model names (`llama-3.3-70b-versatile`, `gemini-2.5-flash`) existence, latency, Pidgin handling, guard false positives.
7. ⚠️ `groupFetchAllParticipating` fields (`announce`, participants' `admin`, LID/phoneNumber) on real accounts; memory spike for accounts in many large groups.
8. ⚠️ Docker image (never built), Render deployment specifics (docs assume Koyeb), memory per online session (estimates: ~150 MB base + ~70 MB/session; unmeasured), single-instance rolling deploy behavior.
9. ⚠️ Broadcast delivery and opt-in flows; order conversation with real customers.
10. ⚠️ The pilot has no recorded results.

## 4. Technical debt
- No CI; tests are timing-sensitive (cooldown sleeps) and share `./data` within a script.
- Menu numbering is hard-coded in tests.
- No data-migration mechanism (settings merge with defaults; Product fields optional).
- Single process, single instance only; no sharding design beyond "a tenant must live on exactly one worker" (and `mutate` locks are in-process only).
- File-store adapter is dev-only; Mongo/Postgres only in production.
- Observability: console logs only; no metrics/alerts besides owner/admin WhatsApp notices and `/health`.
- No per-tenant plugin enable flags; no per-tenant command prefix.
- Hot reload not supported (ESM cache).
- `docs/DEPLOY.md` is Koyeb-specific.

## 5. Performance concerns
500 MB target host: soft limit 380 MB, hard 460 MB, heap 350 MB; media gate serializes downloads/sends across ALL tenants (one slow upload delays others); AI calls limited to 2 concurrent; 15 s provider timeout; status audience up to 800 recipients per status post; Mongo auth-state writes are many small documents.

## 6. Security and privacy concerns
- Secrets only via environment; `.env` is git-ignored and docker-ignored. The user's OLD MEGA-MDX `config.ts` contains hard-coded API keys + an owner number (user informed; not part of this repo).
- Atlas network access `0.0.0.0/0` is needed for hosts without a fixed IP; relies on a strong DB password.
- Customer personal data (names, phone numbers, addresses, order history) is stored unencrypted in the database; no retention/deletion workflow and no data-protection (e.g. NDPR) review has been done. ❓
- Admin power = owner of the control tenant (matched by ADMIN_NUMBER and own-device/own-number messages). Pairing codes are sent to the admin's chat and logged to console (logs may be visible to the host).
- Broadcast and AI messaging raise consent/ban risks; mitigations exist (opt-in, STOP, caps) but are unverified in production.
- Customers of resellers are told nothing about AI unless the reseller's Shop info/instructions do; the AI avoids claiming to be human only by rule 8 ("do not say you are an AI... if asked directly say shop's assistant"). ❓ policy review.

## 7. Requirements needing clarification from the user
1. Price-band edge behavior (KI-07) and confirmation with the client that "between bands -> next band" is acceptable.
2. Hosting target: Render (actual) vs Koyeb (docs). Does the Render plan sleep when idle?
3. Which stage-7/8 proposals are wanted, in what order (renewal reminders, billing, auto-approve, status/DM ingestion, watermark).
4. Whether order stock should reserve at creation (current) or at payment; whether payment details should be auto-sent.
5. Pilot findings to prioritize.
6. Final product name.
