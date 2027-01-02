# MASTER TODO (every outstanding item found in the conversation)

> Updated 2027-01-02 (v0.9.0, 182 checks): photos are saved in the database (`media_blobs`) when a vendor item arrives, posted from the saved bytes, and deleted once the item is posted, ignored or pruned. Earlier 2027-01-01 (v0.8.1, 181 checks): posting fix — a dead photo/video link (expired on WhatsApp or deleted by the vendor), a refused group or an oversize file leaves the queue at once; a temporary error leaves the queue after 3 failed tries. Earlier, 2026-12-26 (v0.8.0, 179 checks): Stages 6, 7, 8, 8d and the Stage 9 items done so far (memory profiling, observability: metrics + structured logs + Problems screen, external metrics, web dashboard) are done. The CI workflow was removed 2026-12-26 at the user's request. Still proposed in Stage 9: Postgres verification, data export/retention (NDPR), i18n; worker sharding is parked. Stage 8d = logo watermark + duplicate photos (sharp accepted as a native dependency). The sections below are historical except the ticked lines in section 2. Earlier note — Updated 2026-12-07: Section 1 is finished (Stage 6 released as 0.3.0, 119 checks). Still open there: the price-band edge question (KI-07). Everything else below is unchanged and still open unless ticked. New: [ ] fix KI-17 (stale broadcast `sending` jobs) · [ ] Day-4 pilot checklist on a real phone.

Legend: [ ] open · [x] done · (U) needs the user's decision · (P) pilot-dependent. Items marked "already in code" exist but are unverified.

## 1. CRITICAL / immediate (do first, in this order)
- [x] (done 2026-12-07) Unzip `reseller-core-stage6-wip.zip`; `npm install`; `npm run build`; confirm tsc clean and suites smoke..smoke7 pass (expected: 10/18/16/17/15/7/5).
- [x] (done 2026-12-07) Fix KI-01 in `scripts/smoke8.mjs` (first `lowStock` assertion expects `[1]`), run `node scripts/smoke8.mjs`.
- [x] (done 2026-12-07) Finish smoke8 (rest of part C: orders; part D: assistant takes orders) and write smoke9 (see guide). Fix every REAL bug they reveal.
- [x] (done 2026-12-07) Add smoke8/smoke9 to the `npm test` chain in package.json.
- [x] (done 2026-12-07) Update README.md, `.env.example` (BROADCAST_GAP_MIN_SEC / MAX_SEC), docs (Home layout, `.orders`, `.report`, price bands, orders/stock/broadcast/summary); bump version to 0.3.0.
- [x] (done 2026-12-07) Produce `reseller-core-stage6.zip` and a short honest summary; update this handover package.
- [ ] (U) Tell the user the price-band edge quirk (KI-07) and ask whether to add a "marginal" mode.

## 2. Feature implementation tasks
Stage 6 (already in code, needs tests/fixes): [ ] order conversation integration · [ ] orders dashboard · [ ] manual order flow · [ ] stock UI + reservation · [ ] reports + summary · [ ] broadcast list + sender · [ ] settings additions · [ ] price-band screen.
Later (proposed, see roadmap): [x] renewal reminders (0.4.0) · [x] billing/payment records (0.4.0) · [x] admin analytics/alerts (0.4.0) · [x] `.admin` broadcast (0.4.0) · [x] auto-approve trusted vendors (0.5.0) · [x] vendor status/DM ingestion (0.5.0) · [x] watermark (0.6.0, sharp) · [x] perceptual hash (0.6.0) · [ ] marginal price bands (dropped) · [ ] per-tenant plugin flags/prefix · [x] multi-item orders (0.5.0) · [x] scheduled posting (0.5.0, set hour) · [x] web dashboard (0.8.0, read-only v1 with WhatsApp code login; admin views included) · [x] external metrics (0.8.0: Prometheus extras, METRICS_TOKEN, docs/MONITORING.md; no live service connected yet) · [ ] sharding (parked 2026-12-26: needs paid hosting with several always-on workers; not possible on Render Free / Botkeep Free).

## 3. Backend tasks
- [ ] Verify `core/aicare.ts` ↔ `core/orderChat.ts` integration paths (order-started/step/confirmed/cancelled/soldout/handoff/noroom) with `aiTakeOrders` on and off.
- [ ] Verify business plugin ordering vs aicare (business priority 35 consumes "subscribe"/"STOP" for non-owner DMs before the AI).
- [ ] Consider persisting order drafts (currently memory only, KI-10) and pruning orders (KI-11).
- [ ] Consider reserving stock at payment instead of creation (KI-08) (U).
- [ ] Review `maybeSendSummary` (marks the day before sending).

## 4. Frontend (WhatsApp UI) tasks
- [ ] Walk through every new numbered screen once on a phone for wording/length (Home 8 options; Settings 11; AI 10).
- [ ] Verify wizard prompts read well in English and Pidgin.

## 5. Database tasks
- [ ] Add retention/pruning policy for orders and subscribers (not defined).
- [ ] Consider indexes if Mongo `getAll()` scans slow down (catalog, orders, leads, jobs).
- [ ] No migration tooling exists; if a stored shape changes, handle absent fields (all new Product/Settings fields are optional/merged).

## 6. API and integration tasks
- [ ] (P) Verify with real vendor posts: album headers, `fileSha256`, forwarded captions, price parsing.
- [ ] (P) Verify posting: media download/re-send, ordering, pacing, status visibility.
- [ ] (P) Verify group/status reply detection, `groupFetchAllParticipating` flags.
- [ ] (P) Verify AI provider keys, model names, answer quality, guard false positives.
- [ ] Verify the typed-prompt LID fix with the user (C-03).

## 7. Security tasks
- [ ] Review customer-data handling (names/addresses/phones unencrypted; deletion/export; NDPR) (U).
- [ ] Remind the user to rotate API keys that were hard-coded in the old MEGA-MDX `config.ts`.
- [ ] Keep `.env` out of git; strong Atlas password; consider IP allowlist when the host has a static IP.
- [ ] Review consent text for AI replies/broadcast (U).

## 8. Testing and debugging
- [ ] Keep every suite green; keep strict waits (`must`); sleep between repeated commands (cooldowns).
- [ ] Re-run `smoke7` (deploy checks) after stage 6 changes (it passed on the working tree today).
- [ ] Add a regression test for each pilot bug.
- [x] (closed 2026-12-26) CI workflow was added and then removed at the user's request (`.github/workflows/ci.yml` deleted). Run `npm run typecheck` and `npm test` locally.

## 9. Deployment and infrastructure
- [ ] (U) Confirm Render plan (sleep/spin-down?) and write `docs/DEPLOY_RENDER.md` (Koyeb guide exists).
- [ ] Build the Docker image on a machine with Docker and fix anything the simulation missed.
- [x] (done 2026-12-26, v0.7.0) Measure memory per session with `scripts/profileMemory.mjs` (~14MB per unlinked socket, base ~186–246MB on Node 24; doctor estimate now 200+30*n). Real host reading recorded 2026-12-26: 174.4MB RSS with 2 linked sessions online of 4, no errors/warnings, under the 380MB soft limit. Still to confirm with all sessions busy and after a full day via `/health` and `/metrics`.
- [ ] Ensure exactly one instance; verify the rolling-deploy takeover behavior on the real host.

## 10. Documentation
- [ ] Update README/PILOT/DEPLOY and these handover files after each stage.
- [ ] Write the customer-facing terms / ban-risk disclosure (draft in PILOT.md) and a customer quick-start.

## 11. Final production readiness checklist (nothing here is done)
- [ ] Pilot completed with ≥1 real reseller for a week; issues triaged.
- [ ] Posting verified at conservative limits with no WhatsApp warnings.
- [ ] AI verified on real conversations; hand-offs reach the owner.
- [ ] Orders/stock verified end-to-end with a real customer.
- [ ] Backups/exports and runbook exist; admin alerts working.
- [ ] Billing/renewal process decided and working.
- [ ] Legal/consent review done; product name decided.
