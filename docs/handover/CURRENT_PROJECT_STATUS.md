# CURRENT PROJECT STATUS (checkpoint) — 2026-12-07

**Project:** Resella / Reseller Bot (`reseller-bot`, working tree `reseller-core`, user's repo folder `/workspaces/Vendora`). Multi-tenant WhatsApp bot for wholesale resellers (ingest vendor posts -> reprice -> post to groups/status -> AI customer care -> orders/stock/reports/broadcast).

## Where we stopped
- **Latest release: Stage 6 complete, package version 0.3.0, `reseller-core-stage6.zip`.** `npm test` runs 119 automated checks, all green, all with fake WhatsApp sockets: 10+18+16+17+15+7+5 (stages 1–5.2 + deploy kit) + 16 (`smoke8`: price bands, order flow, item titles, stock, orders, assistant takes orders) + 15 (`smoke9`: subscribe/STOP, broadcast engine, reports + evening summary, every new dashboard screen).
- Verified only against fake sockets and a fake model. **Nothing in Stage 6 has been seen on a real phone.** Real-world state (🟡 user-reported, Nov 29): pairing works, Render + MongoDB deployment running with one paired customer; no pilot feedback recorded.

## What changed in the final Stage-6 pass (Dec 7)
Audit confirmed the docs matched the code (suites 10/18/16/17/15/7/5 passed; smoke8 failed at KI-01 only). Then:
- KI-01 fixed (test expectation). The never-run orders test passed without changes.
- smoke8 finished (parts D: 12 assistant-order scenarios); smoke9 written; both added to `npm test`.
- **Real bugs found by the new tests/reading and fixed:**
  1. Item titles were the first line of the caption: the assistant said "*Kenwood electric kettle ₦9,600* is ₦9,600", orders stored titles with a price, and the **broadcast digest sent customers the vendor's raw caption incl. the wholesale price**. New `lib/productTitle.ts` (`captionTitle`) strips prices/emoji clutter; used by the order flow, the dashboard and the digest; also the low-stock list.
  2. A subscriber typing "stop" mid-order was unsubscribed but the half-finished order stayed alive (the draft later asked for an address). Opt-out now drops the draft.
  3. A broadcast whose last job was skipped (customer unsubscribed meanwhile) never sent the "finished" notice.
  4. The manual-order and add-subscriber prompts accepted local numbers (0803…), creating a JID WhatsApp can't deliver to; they now require the country code.
  5. Orders created in the same millisecond listed in arbitrary order; the order number now breaks ties.

## Baileys 7.2.0 migration + Render build failure (2026-12-09)
- User reported Render failing: `src/core/message.ts(101,5): TS2322 'string | number | symbol' not assignable to 'string'` (build of commit 62adcf0, package 0.2.0, Render chose Node 26.15 because `engines` was open-ended; build command was just `npm run build`).
- Could NOT reproduce with Baileys rc14, 7.1.1 or 7.2.0 (all compile with the original line). Root cause unconfirmed; most likely a stale cached `node_modules` or a different resolved dependency tree on Render (no install step in the build command). Mitigations shipped: `String(getContentType(...))` so the typing can't matter; Baileys pinned exactly to **7.2.0** (migrated, lockfile regenerated); `engines` `>=20.19.0 <25` + `.node-version` = 22; DEPLOY.md has a Render section (`npm ci && npm run build`, clear build cache once).
- 7.2.0 checks: build clean; 119 checks green; real library constructs a socket with our options; every Baileys export we import exists; no native modules added (only a Node>=20 preinstall check). `sharp`/`jimp` are still not installed, so photo thumbnails are skipped (same as before; sending still works). **Real WhatsApp behaviour of 7.2.0 (pairing, LID handling, receiving) is unverified.**

## First real-phone pilot (2026-12-10) and v0.3.1
User tested the deployed bot (Render, Baileys 7.2.0, Node 22): builds, starts, links the admin number, posts vendor items to the user's group. Findings and fixes (all in v0.3.1, tests added to smoke8/smoke9, 121 checks):
1. A TV caption "Ultra-HD 4k ... Fixed price: 395k" was read as two prices (4k = ₦4,000). Fix: `2k/4k/8k` next to resolution words (Ultra-HD, UHD, HDR, inch(es), Smart…) or before TV/video/camera words is not a price; a bare 4k on a TV/camera line is dropped when a bigger price is also written ("TV 4K 150k"); a price written right after a price word ("Fixed price:", "@", "=") now beats an unlabelled one.
2. "iPhone 17 Pro | … | 1.320M @ Ikeja" had no price found (the parser had no million suffix) so the item was held back. Fix: `1.320M`, `1.2m`, `N2.5m`, `2 million`, `1 mil`; a bare `5M HDMI cable` or `1.5m rope` stays a length.
3. A newly linked customer got no confirmation (only the admin's "Bot online" note existed). Fix: on a customer's first-ever connection they get a short welcome in their own chat and the admin gets "✅ id (number) is linked and online"; once only (`welcomedAt` on the tenant record), skipped for the admin's own number. NOTE: existing customers who linked before this release will get the welcome once on their next connect.
Observed OK on a real phone: pairing code flow for a second number, link success, posting. Still unverified on a real phone: Stage 6 orders/stock/broadcast.

## Pilot round 2 (2026-12-15) and v0.3.2 (124 checks)
User is on Day 4 of PILOT.md and reported from real phones:
1. Friend's trial ended 2026-12-12 but the session was still online/"active" on the 15th. Could NOT reproduce a failure of `enforcePlans` (a faithful test halts an expired, started tenant at the next sweep). Real weaknesses found and fixed: admin Start/Restart revived an expired customer (now refused: "plan ended… extend first"); `SessionManager.start()` never checked expiry (now refuses and marks expired); a session reconnecting after its end date was not checked (now halted on connect); the sweep ran every 10 min with its clock reset by every Render restart (now every 2 min and once right after boot); one bad record could stop the sweep reaching others (now per-record try/catch); extending a running customer now updates the live copy at once. Root cause of the specific incident is UNCONFIRMED: if it recurs, get the Render log lines containing `halted:` / `plan ended` and ask whether Start/resume was pressed.
2. The assistant answered ordinary chats: (a) any non-group, non-status chat counted as a customer DM, including WhatsApp Channels (`…@newsletter`, ids like 120363…) whose posts became "leads"; fixed: only `@s.whatsapp.net` / `@lid` chats are people. (b) in always/away mode every real 1:1 chat was answered (partner, friends); new setting `aiAudience` (default `shop`, last option on the AI screen so menu numbers are unchanged): a NEW private chat is answered only if it names an item (search score ≥0.5), uses shop words (`lib/shopTalk.ts`), replies to a post/status, or a conversation/order is already under way. A first bare photo/voice note from a stranger is ignored in shop mode (judgement call; "Everyone" restores the old behaviour). `.ai test` reports `(no reply: not-shop-related)`.
Existing leads created from Channels stay in the Leads list until marked done/pruned.

## Pilot round 3 (2026-12-17) and v0.3.3 (126 checks)
1. **AI never worked on Render even with Groq and Gemini keys: root cause = my stale defaults.** Groq retired `llama-3.3-70b-versatile` on 2026-08-16; Google shut down `gemini-2.5-flash` on 2026-12-01 (reroutes to a newer model; our `thinkingBudget:0` is a 2.5-only setting). Every call failed → every reply fell back to "let me confirm with the owner". Fixed: each provider has a model LIST (Groq `openai/gpt-oss-120b`, `openai/gpt-oss-20b`; Gemini `gemini-flash-latest`, `gemini-3.5-flash`), a retired model is skipped and the working one remembered, `GROQ_MODEL`/`GEMINI_MODEL` still override; reasoning models get `reasoning_effort:low` and a ≥1024 token limit; Gemini only gets `thinkingConfig` for 2.5 models; env values are stripped of pasted quotes/spaces; `GOOGLE_API_KEY` accepted; new owner command **`.ai check`** tests every provider/model live and explains 401/403/404/429/timeouts; `.ai test` points to it. NOT verified against the live APIs (sandbox has no access): the model names come from the providers' own deprecation pages as of Dec 2026. If `.ai check` still fails, get its output.
2. **Exact-profit price bands** (user request): a band can be `add 1500` / `add ₦1,500` / `add 2k` instead of a percentage; price = vendor + amount, never rounded; mixing allowed; ambiguous bare 101–500 is asked. Tier gets optional `addAmount`. This also answers KI-07's concern for resellers who think in flat profit. Boundary: a band's top price is inclusive (₦5,000 belongs to "1000-5000").
3. User uploaded `chatbot.js` (a "MEGA Bot" group-chat personality plugin that calls four anonymous third-party GET endpoints: zellapi.autos, hercai.onrender.com, discardapi.dpdns.org with a shared `apikey=guru`) and suggested using it instead of Groq. NOT adopted: it would send customers' messages to unknown servers, has no knowledge of items/prices (so it would invent them; the price guard cannot work), instructs the model to claim to be human and be sarcastic, and the endpoints are unofficial and unreliable. Alternative if the user wants a no-cost option: any OpenAI-compatible provider through `AI_BASE_URL`/`AI_API_KEY`/`AI_MODEL`.

## Exact next steps
1. User decision (KI-07): keep stepped price bands, or add a monotonic "marginal" mode? Tell the client about the edge quirk.
2. Run the Day-4 pilot checklist (`docs/PILOT.md`) on a real phone; send back logs/screens. Pilot results decide the order of Stages 7–9 (proposals only, see DEVELOPMENT_ROADMAP.md).
3. Open design questions: KI-08 (reserve stock at order vs at payment), KI-09 (auto-send payment details), KI-13 defaults.

## Do NOT assume
- That Stage 6 works on real WhatsApp. That the Docker image builds (never built). That stages 7/8 are approved.

## Quick commands
`npm install` (`.npmrc` legacy-peer-deps; `npm ci --omit=optional` also works) · `npm run build` · `npm test` (all 9 suites) · `node scripts/smokeN.mjs` · `npm run doctor` · `npm run cli -- list`. Tests refuse to run if MONGO_URL/POSTGRES_URL/MYSQL_URL/DB_URL are set.
