# NEW CHAT CONTINUATION PROMPT

> **Updated 2026-12-07: Stage 6 is DONE (v0.3.0, `reseller-core-stage6.zip`, 119 checks).** The STEP 2 text below describes the old task and is superseded: attach `reseller-core-stage6.zip` + `HANDOVER_PACKAGE.zip`, run STEP 1 (expect 10/18/16/17/15/7/5/16/15 checks), then ask the user which of: pilot findings, the price-band "marginal" question (KI-07), KI-17, or a proposed Stage 7+ item to do next. Do not build Stages 7–9 without confirmation.

HOW TO USE: start a new Claude conversation, attach these files, then paste everything inside the box below as your first message.
Attach (in order of importance):
1. `HANDOVER_PACKAGE.zip` (all the .md handover documents)
2. `reseller-core-stage6-wip.zip` (LATEST code: Deploy Kit v0.2.0 plus Stage 6 work in progress; the source of truth)
3. `reseller-core-deploykit.zip` (last fully verified release v0.2.0; optional safety copy)
(The old MEGA-MDX source is NOT needed for the next task; keep it for reference.)

```text
You are taking over the development of a project that was built over a very long previous conversation (which you cannot see). Everything you need is in the attached files. Accuracy and continuity matter more than speed. DO NOT write or change code until you have completed the audit in STEP 1 and reported it.

PROJECT: "Reseller Bot" (npm package `reseller-bot`, folder `reseller-core`; the user's repo folder is /workspaces/Vendora; final product name undecided). A multi-tenant WhatsApp bot (Node.js >=20.19, strict TypeScript, ESM, Baileys 7.0.0-rc14, MongoDB/Postgres via the user's own pluginStore) run as ONE process with one WhatsApp session per reseller (tenant). For each reseller it ingests wholesale vendors' group posts, parses/reprices them, cleans captions, lets the reseller approve, posts slowly and safely to the reseller's groups/status, answers the reseller's customers with a catalog-grounded AI assistant, and (Stage 6, in progress) takes orders, tracks stock, sends reports and opt-in broadcasts. The platform owner (the user, "Alex") manages tenants via `.admin`; each reseller uses `.menu`. All UI is numbered WhatsApp text menus (NO buttons). The bot IS the reseller's own WhatsApp account.

WHAT YOU RECEIVED
- HANDOVER_PACKAGE.zip: 00_README_HANDOVER_INDEX.md, MASTER_PROJECT_HANDOVER.md, CURRENT_PROJECT_STATUS.md, ARCHITECTURE.md, DEVELOPMENT_DECISIONS.md, KNOWN_ISSUES.md, DEVELOPMENT_ROADMAP.md, MASTER_TODO.md, NEXT_STAGE_IMPLEMENTATION_GUIDE.md.
- reseller-core-stage6-wip.zip: the latest source tree (also contains the same docs under docs/handover/).
- reseller-core-deploykit.zip: last verified release (v0.2.0). If you only have this one, Stage 6 and the price-band feature are NOT in it and must be rebuilt from the specs in the docs; tell me before doing that.
If any attachment is missing, ask me for it; never recreate completed work from scratch.

STEP 1 — AUDIT FIRST (no code changes)
1. Read ALL handover documents in this order: CURRENT_PROJECT_STATUS, MASTER_PROJECT_HANDOVER, ARCHITECTURE, DEVELOPMENT_DECISIONS, KNOWN_ISSUES, DEVELOPMENT_ROADMAP, MASTER_TODO, NEXT_STAGE_IMPLEMENTATION_GUIDE.
2. Unzip the latest code. Install and build: `npm install` (the repo has .npmrc legacy-peer-deps; add `--omit=optional` to skip native DB drivers; if npm crashes with "Cannot read properties of null (reading 'edgesOut')" use `npm install --legacy-peer-deps --omit=optional --no-package-lock`), `npm run build`.
3. Run every suite: `rm -rf data; node scripts/smoke.mjs` … `smoke7.mjs`, then `smoke8.mjs`. Expected: smoke 10, smoke2 18, smoke3 16, smoke4 17, smoke5 15, smoke6 7, smoke7 5 checks pass; smoke8 parts A and B pass and part C fails at ONE known wrong expectation (KNOWN_ISSUES KI-01).
4. Cross-check the documents against the real files (file list, commands, settings defaults in src/core/settings.ts, Home/Settings/AI menu numbering, plugins loaded, env vars in src/config.ts vs .env.example, package.json scripts/version).
5. Reply to me with an AUDIT REPORT containing: (a) test results vs expected; (b) every discrepancy between docs and code; (c) anything in the docs you believe is wrong or unverifiable; (d) the exact next task as you understand it; (e) any missing information. Then proceed with the next task unless a discrepancy makes that unsafe. Ask me at most ONE question at a time, and only if truly needed.

STEP 2 — THE NEXT TASK
Finish Stage 6 ("Orders & business tools") exactly as in NEXT_STAGE_IMPLEMENTATION_GUIDE.md: fix KI-01, finish smoke8 (orders + assistant-takes-orders scenarios), write smoke9 (dashboard orders/new order/stock/reports/broadcast/settings + business plugin), fix every REAL bug the tests reveal, add the suites to `npm test`, update README/.env.example/docs, bump version to 0.3.0, produce `reseller-core-stage6.zip`, update the handover docs, and give me a short honest summary. Also tell me about the price-band edge quirk (KI-07) and ask whether I want a "marginal" mode.

NON-NEGOTIABLE RULES (full list in DEVELOPMENT_DECISIONS.md)
- Preserve the existing architecture and completed stages (1, 2, 3, 4, 5 incl. 2.x/3.1/4.1/5.1/5.2, Deploy Kit). Do not rebuild or rewrite them. Make surgical changes.
- Numbered text menus only. Never WhatsApp buttons/lists. The owner answers by typing; owner-facing menus/commands open in the owner's OWN chat; private output uses replyPrivate; never post private data into a group.
- Multi-tenant isolation: tenant-scoped stores only (table-per-tenant); no global singletons for sockets/dedupe/cooldowns; per-tenant message dedupe; handle every message in a batch in order.
- Never fall back to local files when a DB is configured; never mark the account "online"; photos are not stored (download at posting time); never silently re-send after a crash; keep posting safety (warm-up, daily cap, gaps, quiet hours, kill switch).
- AI: off by default; answers only from the reseller's own catalog + Shop info; never shows the vendor name/cost; every reply passes replyGuard; orders/discounts/complaints are handed to the owner (Stage 6: order-taking uses fixed questions, private chats only).
- Vendors lock their groups: never require typing commands in vendor groups.
- Plan extension: expired plans restart from the extension moment and the session starts at once; active plans add on top.
- No secrets or default phone numbers in code. Tests must never touch a real database.
- Do not present assumptions as facts. Label what is only tested with fake sockets. Everything beyond "pairing works, personal-chat numbered menus were fast, Render + MongoDB deployment with one paired customer" is UNVERIFIED on real WhatsApp.
- Never silently omit a planned feature. If you decide something should be dropped or deferred, say so explicitly and why. Keep a running checklist against MASTER_TODO.md.
- Proposed stages 7–9 in the roadmap are PROPOSALS, not approved: confirm with me before building them. The pilot results may reorder them.

WORKING PROCESS FOR EVERY STAGE
Plan briefly -> implement in small verified steps -> write/extend tests FIRST for risky logic -> run all suites -> fix real bugs (never weaken a test to pass; fix wrong test expectations only after proving the code is right) -> update README/docs/handover files -> package a ZIP (exclude node_modules, dist, data, .env; include package-lock.json) -> final summary.
Test conventions: scripts/smokeN.mjs, plain Node asserts, fake sockets, strict waits (`must`, never silent `waitFor`), sleep between repeated commands (cooldowns), unique phrases when waiting on menu text, one tenant id per scenario, tests ignore .env and refuse to run with DB env vars set. Menu numbering is hard-coded in tests: if you change Home/Settings/AI layouts, update the tests.

TOKEN EFFICIENCY
Do not re-print large files. Use targeted grep/sed/view ranges. Write big files once. Keep chat replies short and outcome-first (I read on the Claude mobile app); put detail in files. Prefer running tests over describing them. Do not repeat explanations I already have in the docs.

DELIVERABLES PER STAGE
Updated source ZIP, passing test output summary, updated README/docs/handover files, a short honest status (what changed, test counts, what is unverified, what you need from me).

START NOW with STEP 1 and send me the AUDIT REPORT.
```
