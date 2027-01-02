# KNOWN ISSUES, RISKS AND UNRESOLVED QUESTIONS (as of 2027-01-02, v0.9.0)

**Resolved in the Stage-6 release (0.3.0):** KI-01 (test expectation fixed), KI-02 (smoke8 finished, smoke9 written, both in `npm test`), KI-03 (Stage-6 code now covered by smoke8/9 with fakes), KI-04 (README/.env.example/PILOT updated, version 0.3.0), KI-05 (the Stage-6 ZIP is the release), KI-06 (order-taking tested with `aiTakeOrders:true`). The original entries below are kept for history.

**New in 0.9.0 (saved photos in the database):**
- **KI-52** CLOSED as a root cause in 0.9.0: the vendor's photos are now saved in the customer's database (`media_blobs`) when an item arrives, and posting sends those bytes, so a dead WhatsApp link no longer breaks a post. Remaining limits: **photos only** (videos still use the WhatsApp link); a photo (or item) bigger than `STORED_MEDIA_MB` (default 6 MB of photo bytes per item) is not saved and falls back to the link; photos are saved at the database level as base64, so 6 MB of photo bytes take about 8 MB of the database (Atlas Free is 512 MB — watch it with many items waiting for approval). The saved copy is deleted when the item is posted, ignored, or pruned (older than 30 days). **Not seen on the real host yet**: the MongoDB adapter was not run here (the sandbox uses local files); the store uses the same `set`/`get`/`del` path as every other table. Items already in the queue with dead links from before 0.9.0 (the user's screenshot showed 511 failed jobs) are not fixed by this; v0.8.1's rule removes them from the queue when they fail. Tested with fake sockets in `smoke4` and `smoke16`.
- **KI-53** A re-post of an item replaces its media details and saved photos with the new upload (so it can be posted again after the WhatsApp link dies). If a re-post arrives while the item is still queued, the saved photos are replaced with the fresh ones; posting then uses the new bytes.

**History (v0.8.1, dead photo links leave the queue):**
- **KI-52 (original entry, kept for history)** Photo bytes were not stored (only WhatsApp's descriptor), so an item could only be posted while its WhatsApp link worked. On the user's host a link from around 2026-12-24 had `oe=` (expiry) 2026-12-29 06:41 UTC and then failed with `Failed to fetch stream from https://mmg.whatsapp.net/...`. Since v0.8.1 that error is permanent: the job leaves the queue at once, the owner is told, and the item returns to Approved. Trade-off: a real network fault on the host can also produce `Failed to fetch stream`; that item is then not retried automatically (approve it again to retry) — this stays true for videos and unsaved photos in 0.9.0.

**New in 0.8.0 (Stage 9 items 4 & 5: external metrics, web dashboard):**
- **KI-50** The web dashboard (`/dashboard`) has only been tested at the HTTP/HTML/API level (`smoke18`), not viewed in a real browser. The `.web` login from a real phone, the page layout on a phone, and `/dashboard` behind the host's proxy are unverified. It is read-only v1: no approve/mark-paid/settings actions. Login tries are rate-limited in memory (10 per 10 minutes per address), so a restart resets the counter. Login codes and tokens live in the `core` database tables, so a 12-hour login survives a restart.
- **KI-51** External monitoring: no service was connected from this workspace (none in the catalog). `docs/MONITORING.md` is a guide; its scrape config and alert rules have not been run against a live Prometheus-compatible service. `/metrics` is protected only when `METRICS_TOKEN` is set; without it anyone with the URL can read counters and customer ids (`reseller_tenant_online`). `/health` stays open by design.

**New in 0.7.0 (Stage 9: memory profile, metrics, structured logs):**
- **KI-45** Memory numbers come from `scripts/profileMemory.mjs` with **unlinked** real Baileys sockets on the sandbox (Node 24): base ~186MB (profiler; full bot ~246MB), ~14MB per session. **First real-host reading** (user's host, 2026-12-26, `/metrics`): RSS 174.4MB (heap used 52.5MB) with 2 linked sessions running and online of `MAX_SESSIONS=4`, under the 380MB soft limit (hard limit 500MB on this host); 0 errors and 0 warnings after 648s uptime (41 messages received, 41 handled). This is lower than the doctor estimate (`200 + 30*4 = 320MB`), which stays a rough guard, not a measurement. Linked, busy sessions (Signal key cache, traffic) and photo decoding can use more: re-check `/health` `rssMb` and `/metrics` when all 4 sessions are busy and after a full day, and tune `MAX_SESSIONS` there.
- **KI-46** Metrics counters and the Problems list are in memory only and reset on every restart. `/metrics` is unauthenticated like `/health`; it shows aggregate counters, counts and gauges only (no phone numbers, no message text). Problem messages are shown only in the admin's WhatsApp screen.
- **KI-47** JSON logs apply only when `LOG_FORMAT=json`; the default stays `[tag] message` text. `LOG_LEVEL` still controls only the Baileys pino logger. A few CLI outputs (doctor, cli) stay plain text by design. Event names are not a stable public schema yet.
- **KI-48** The Problems list keeps the last 50 warnings/errors (8 on screen, messages truncated to 80 chars). Routine warnings (reconnects, skipped photo fingerprints, blocked AI replies, retried posts) will fill it; a high count is not by itself a fault.
- **KI-49** CLOSED 2026-12-26: the CI workflow (`.github/workflows/ci.yml`) was removed at the user's request. There is no CI now; run `npm test` locally. The suites are timing-sensitive (cooldown sleeps) and share `./data` within a script; the one clock-dependent test found while CI existed (smoke13 section E) stays fixed.

**New in 0.6.0 (Stage 8d: logo watermark, duplicate photos):**
- **KI-41** Duplicate detection is a heuristic: an 8-bit (of 64) difference-hash distance, comparing only the FIRST photo of each item. Re-compressed/resized copies of a clean product photo came out 6 bits apart in tests, while different made-up photos were far apart; real vendor photos (watermarks, collages, screenshots of the same product from different angles, heavy overlays) have NOT been tested. If it misses look-alikes, raise `PHASH_MAX_DISTANCE`; if unrelated products get flagged, lower it. Items created before v0.6.0 have no fingerprint and cannot be matched against.
- **KI-42** The watermark is fixed in look: bottom-right, 22% of the photo width (36–300px), 3% margin, full logo opacity, no position/opacity setting. Videos, and items already queued before the logo was saved, are unchanged (the logo is applied at send time, so queued photos do get it if the watermark is on when they are sent). Photos from real phones with EXIF rotation, and WebP/HEIC sources, are unverified on real posts.
- **KI-43** Every NEW vendor post's first photo is now downloaded at intake to read its fingerprint (previously photos were only downloaded at posting time). It is one image at a time across all tenants, capped by `MAX_IMAGE_MB`, and bytes are still not stored; a failed download only means "no fingerprint". On a 512 MB host, a huge photo being decoded for intake or watermarking adds a short memory spike (sharp/libvips is native memory, so `MEM_*_MB` from `process.memoryUsage()`/RSS includes it but the heap limit does not cap it). Watch `/health` `rssMb` while posting at first.
- **KI-44** **KI-40 resolved in 0.6.0**: native modules accepted by the user; sharp is a real dependency (pinned 0.35.6) and the Dockerfile adds its linux-x64 build explicitly. The Docker image was still not built with Docker here; the install sequence was simulated and sharp loads.

**New in 0.5.0 (Stage 8):**
- **KI-36** "Scheduled posting time" was vague in the roadmap; built as "post this item / batch from a chosen hour" (once). There is no recurring "every day at 6pm" schedule. Confirm with the user if that is what they meant.
- **KI-37** Status/DM intake (8c) is built on assumed WhatsApp message shapes and has never seen a real Status or vendor DM. Known limits: only senders whose phone number WhatsApp reveals can be matched (@lid-only senders are ignored); WhatsApp only delivers a Status someone shared with you; a Status's media may stop being downloadable after about 24 hours, so approve those items the same day. A vendor's DMs are consumed (never answered by the assistant) even when that vendor is paused.
- **KI-38** Auto-approve counts "medium" price confidence as sure (same rule as bulk approve). If that is too loose, require "high" in `maybeAutoApprove` (core/autoApprove.ts uses `needsReview`).
- **KI-39** Caption header/footer are per shop, not per vendor. Multi-item orders: the second item must be named clearly (an ambiguous name asks again, then returns to the summary); up to 5 different items.
- **KI-40** ✅ RESOLVED in 0.6.0 (sharp added; see KI-41..44 at the top). Original: parked: logo watermark and image-duplicate detection (native image libraries vs the no-native-modules rule): needs a decision.

**New in 0.4.0 (Stage 7):**
- **KI-28** ✅ RESOLVED in 0.4.1 (`.admin delete`, core/deleteCustomer.ts, core/purge.ts). Payments are kept; backups and AI-provider logs are outside its reach. Original problem: no way to delete a customer's data.
- **KI-34** The delete purge is tested on the file backend; run it once on a throwaway customer in production and check the database. Empty tables remain for a deleted customer.
- **KI-35** Deleting signs the device out of WhatsApp best-effort (8 s). If it fails the admin is told to ask the customer to remove the device by hand.
- **KI-29** Billing, reminders, alerts, activity and notices are tested only with fake sockets and a fake clock. Never run on a real phone. Things only a real run shows: whether a message from the control tenant to a customer who has never chatted with that number is delivered normally; reminder wording; how WhatsApp treats several reminders in a row.
- **KI-30** A notice to all customers is not resumed after a restart (the admin is told who was reached). Reminders are not affected (they are re-evaluated every run).
- **KI-31** `PLATFORM_NAME` defaults to "your reseller bot" and `RENEWAL_INFO` is empty, so reminders say "Reply to this message to renew." until the admin sets them.
- **KI-32** Which Render plan the user runs on is unknown. A Free web service spins down after 15 minutes without inbound traffic (Render docs) and would take every customer offline.
- **KI-33** Revenue is not summed across customers on the Activity screen on purpose (customers may use different currencies); the Billing screen sums only the admin's own payments, in `PLATFORM_CURRENCY`.

**Resolved in 0.3.5:** KI-07 (prices are monotonic; Baileys 7.2.4 confirmed on a real phone, so KI-22's basics are verified).

**Resolved in 0.3.4:** KI-17 (stale `sending` broadcast jobs are now failed on tenant start; see status), Baileys upgraded to 7.2.4, Gemini model list refreshed.

**New since then (found in the final pass):**
- **KI-27** AI model names go stale (see status "Pilot round 3"). Defaults are now lists and `.ai check` exists, but every future retirement still needs someone to update `DEFAULT_MODELS` in `core/ai.ts` (check console.groq.com/docs/deprecations and ai.google.dev/gemini-api/docs/deprecations each quarter) unless the owner sets `*_MODEL` themselves. Live behaviour of gpt-oss and the Gemini aliases is unverified. 2026-12-22 refresh: Gemini list is `gemini-flash-latest`, `gemini-3.8-flash`, `gemini-3.5-flash`; Gemini 4 Argon is deliberately not a default (premium, no free tier).
- **KI-24** Expiry incident of 2026-12-12→15 (trial still online) root cause unconfirmed, see CURRENT_PROJECT_STATUS.md; hardened in 0.3.2.
- **KI-25** The shop-only filter is a word list (`lib/shopTalk.ts`) plus item search, not understanding: a real customer whose FIRST message has no shop word and names no item ("Hello", a bare photo, "send details") is ignored until they say something shop-like. The bot cannot tell saved contacts from strangers (Baileys gives no reliable contact list). Possible later: owner-managed "always answer / never answer" numbers.
- **KI-26** Menu number references in older docs (e.g. "AI screen option 10 = Take orders") are unchanged; the new *Answers* toggle is option 11.
- **KI-23** The price parser is heuristic. The first pilot found two real misses (resolution "4k", million suffix; both fixed). Expect more with real vendor captions (other abbreviations, "1.3M" written as "1,3M", prices in words). Ask the user to send any caption that came out wrong and add it to smoke8 section B3.
- **KI-21** Render build failure (TS2322 in message.ts) root cause unconfirmed, see CURRENT_PROJECT_STATUS.md. If it recurs after the user deploys 0.3.0 with `npm ci && npm run build`, ask for the full log including the install step.
- **KI-22** Baileys 7.2.4 (upgraded from 7.2.0, which the user did run on Render: build, start, admin link and vendor posting worked) is unverified on real WhatsApp for the rest (pairing code, session restore from the database, receiving group/DM messages, sending photos without a thumbnail library).
- **KI-17** ✅ RESOLVED in 0.3.4 (`recoverStaleBroadcasts`, smoke9). Original problem: a broadcast job that was `sending` when the process crashed stayed `sending` forever, so that broadcast never reported completion.
- **KI-18** Owner-only text still derives names from the raw first caption line (queue screen names, `notifyOwner` posting notices, publisher), so it can show the vendor's price. Harmless for the owner; customer-facing text and orders use `captionTitle`.
- **KI-19** The evening summary marks the day at the first check after `summaryHour`; if nothing has happened yet at that moment and something happens later, there is no summary that day (open orders keep it alive).
- **KI-20** An item's name shown to customers is the first caption line with prices removed; vendor captions that start with a slogan ("NEW ARRIVAL!!!") give a poor name. A caption-editing/name field was never built.
- Doc corrections: the guide's expected first reply for stock 5 omitted the deliberate "(only N left)" suffix (shown when 1–5 are in stock).

Nothing here is invented to look complete. Items marked ❓ are uncertain; items marked ⚠️ are unverified on real systems.

## 1. Concrete open defects (in the working tree)
- **KI-01 (test bug, not product bug)** `scripts/smoke8.mjs`, part C (stock test), the first `lowStock` assertion expects `[]` but the correct value is `[1]`: after the sequence in that test, item `a` holds stock 1, and `lowStock(threshold=2)` rightly lists it. FIX: change `assert.deepEqual((await stock.lowStock(ctx)).map((x) => x.stock), [])` to expect `[1]`. The later assertion (`[2]` after `setStock(a,2)`) is correct. Everything after this line in smoke8 (the rest of part C: orders test) has NEVER RUN.
- **KI-02** `smoke8.mjs` is incomplete (parts A, B pass; C fails at KI-01; part D "assistant takes orders" and a second file `smoke9.mjs` for the dashboard/reports/broadcast/settings are NOT written). `package.json` `test` script does not include smoke8/9.
- **KI-03** Stage 6 code has NO automated tests yet for: `orderChat.ts` integration with `aicare.ts`, `businessScreens.ts` (orders/new order/stock/reports/broadcast/subscribers/tiers screens), `reports.ts`, `broadcast.ts`, the `business` plugin (subscribe/STOP, schedules, `.orders`, `.report`), Settings additions (delivery fee, payment details, order updates, summary toggles/hour), the AI screen "Take orders" toggle. It type-checks and the 7 older suites pass, but behavior is unproven.
- **KI-04** Documentation not updated for Stage 6: `README.md` (still describes the pre-stage-6 Home layout, no `.orders`/`.report`, no price bands/orders/stock/broadcast), `.env.example` (missing `BROADCAST_GAP_MIN_SEC`, `BROADCAST_GAP_MAX_SEC`), `docs/DEPLOY.md`/`PILOT.md`. Version still `0.2.0`.
- **KI-05** The last delivered ZIP (`reseller-core-deploykit.zip`, v0.2.0) does NOT contain Stage 6 or the price-band feature. They exist only in the working tree snapshot `reseller-core-stage6-wip.zip` (provided with this handover).
- **KI-06** `scripts/smoke5.mjs` helper `shop()` pins `aiTakeOrders:false` and sets env `AI_CUSTOMER_HOURLY_CAP=4`; the default of `aiCustomerHourlyCap` was changed 10 -> 20 for the order wizard. Order-taking behavior must be tested in the new suite with `aiTakeOrders:true`.

## 2. Design quirks / unresolved design decisions
- **KI-07** ✅ RESOLVED in 0.3.5. A selling price is never below what any cheaper band-top sells at (`resalePrice` in lib/pricingEngine.ts; `bandPrice` is the raw per-cost price). With the client's table, costs ₦7,000–₦7,280 all sell at ₦9,100. A "marginal" mode was rejected (it would cut every price above the first band). Still to tell the client. Original problem: ₦7,000 → ₦9,100 but ₦7,100 → ₦8,900, and costs between bands used the next band's lower %.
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
4. ⚠️ Posting: media download from stored descriptors (the URL's `oe=` value is its expiry; one real link expired about 5 days after its media date, exact WhatsApp lifetime unknown), re-sending photos/videos, captions, ordering, pacing tolerated by WhatsApp, status posts being visible (statusJidList behavior), ban/rate-limit behavior.
5. ⚠️ Group-reply detection (customer quoting a bot post) and status-reply detection (`contextInfo.remoteJid === 'status@broadcast'`).
6. ⚠️ AI: real model output quality, default model names (now `openai/gpt-oss-120b`, `gemini-flash-latest` / `gemini-3.8-flash`; the old `llama-3.3-70b-versatile` and `gemini-2.5-flash` are retired) existence, latency, Pidgin handling, guard false positives.
7. ⚠️ `groupFetchAllParticipating` fields (`announce`, participants' `admin`, LID/phoneNumber) on real accounts; memory spike for accounts in many large groups.
8. ⚠️ Docker image (never built), Render deployment specifics (docs assume Koyeb), memory with all sessions busy (Stage 9 measured ~14MB per unlinked socket plus ~186–246MB base on the sandbox; real host reading 174.4MB RSS with 2 linked sessions online of 4, 0 errors/warnings, under the 380MB soft limit), single-instance rolling deploy behavior.
9. ⚠️ Broadcast delivery and opt-in flows; order conversation with real customers.
10. ⚠️ The pilot has no recorded results.

## 4. Technical debt
- No CI workflow since 2026-12-26 (removed at the user's request; KI-49 closed). Run `npm run typecheck` and `npm test` locally. Tests are timing-sensitive (cooldown sleeps) and share `./data` within a script.
- Menu numbering is hard-coded in tests.
- No data-migration mechanism (settings merge with defaults; Product fields optional).
- Single process, single instance only; no sharding design beyond "a tenant must live on exactly one worker" (and `mutate` locks are in-process only).
- File-store adapter is dev-only; Mongo/Postgres only in production.
- Observability: `/health` + `/metrics` (JSON/Prometheus text), in-process counters, admin Problems screen and optional JSON logs (`LOG_FORMAT=json`); no external metrics/log service yet.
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
