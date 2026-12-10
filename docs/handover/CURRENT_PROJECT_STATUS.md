# CURRENT PROJECT STATUS (checkpoint) — 2026-11-29

**Project:** Reseller Bot (`reseller-bot`, working tree `reseller-core`, user's repo folder `/workspaces/Vendora`). Multi-tenant WhatsApp bot for wholesale resellers (ingest vendor posts -> reprice -> post to groups/status -> AI customer care -> orders/stock/reports/broadcast).

## Where we stopped
- **Latest COMPLETED and VERIFIED release:** Deploy Kit, `reseller-core-deploykit.zip`, package version **0.2.0**. 88 automated checks pass (10+18+16+17+15+7+5 across `scripts/smoke.mjs … smoke7.mjs`), all with fake WhatsApp sockets.
- **Work in progress after that release (Stage 6 "Orders & business tools"), NOT yet packaged as a release:** present in the working tree and in `reseller-core-stage6-wip.zip` (snapshot made for this handover).
  - Done and compiling: price bands (client's pricing request) incl. parser/UI/render; stock module; orders module; order-conversation state machine + glue wired into the AI engine; reports + evening summary; broadcast list; `business` plugin (`.orders`, `.report`, subscribe/STOP, schedules); `businessScreens` (orders, new order, stock, reports, broadcast, subscribers, price bands); Home menu re-laid-out; Settings/AI screens extended.
  - Verification state of the working tree today: `tsc --noEmit` clean; `smoke.mjs`…`smoke7.mjs` all pass (88 checks) after the Home renumbering; `smoke8.mjs` (stage-6 tests) part A (price bands) and part B (order-flow state machine) PASS, part C (stock/orders) FAILS at ONE wrong test expectation (KNOWN_ISSUES KI-01), so the orders test and everything after it has not run; the assistant-order-conversation tests (part D) and `smoke9` (dashboard/reports/broadcast) are NOT written.
- **The user's real-world state (🟡 user-reported):** running on Render with MongoDB, has paired a customer (pilot started). No pilot feedback recorded.

## Exact next development task
Finish Stage 6 (see NEXT_STAGE_IMPLEMENTATION_GUIDE.md):
1. Fix KI-01 (one line), re-run `node scripts/smoke8.mjs`.
2. Write smoke8 part D and smoke9 per the scenario lists in the guide; fix real bugs they reveal.
3. Add smoke8/9 to `npm test`; run all suites clean.
4. Update README / `.env.example` / docs; bump version to 0.3.0; produce `reseller-core-stage6.zip`.
5. Report to the user what is and is not verified; raise the price-band edge question (KI-07).

## Do NOT assume
- That Stage 6 works (only its pure parts are tested).
- That anything beyond pairing/menus/Mongo-on-Render has been verified on a real phone.
- That the Docker image builds (never built).
- That the stage numbering 7/8 in the roadmap is approved (proposal only).

## Quick commands
`npm install` (uses `.npmrc` legacy-peer-deps; add `--omit=optional` to skip native DB drivers) · `npm run build` · `npm test` (stages 1–5.2 + deploy suites; smoke8 not included yet) · `node scripts/smoke8.mjs` · `npm run doctor` · `npm run cli -- list`. Tests refuse to run if MONGO_URL/POSTGRES_URL/MYSQL_URL/DB_URL are set.

## Files delivered so far (all in the user's downloads from this chat)
`reseller-core-stage1.zip`, `stage2`, `stage2.1`, `stage2.2`, `stage2.3`, `stage3`, `stage3.1`, `stage4`, `stage4.1`, `stage5`, `stage5.1`, `stage5.2`, `reseller-core-deploykit.zip` (latest verified). Plus (with this handover) `reseller-core-stage6-wip.zip` and `HANDOVER_PACKAGE.zip`.
