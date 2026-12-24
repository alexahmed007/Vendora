# NEXT STAGE IMPLEMENTATION GUIDE — finish Stage 6 (Orders & business tools)

Audience: the next AI conversation. Everything below is derived from the real working tree and conversation. Do NOT start with new features: audit, run the suites, then follow the steps.

## 0. Setup and baseline (expected results)
```
unzip reseller-core-stage6-wip.zip && cd reseller-core
npm install            # .npmrc has legacy-peer-deps; add --omit=optional to skip native DB drivers
npm run build          # tsc, must be clean
for f in smoke smoke2 smoke3 smoke4 smoke5 smoke6 smoke7; do rm -rf data; node scripts/$f.mjs | tail -3; done
rm -rf data; node scripts/smoke8.mjs   # EXPECTED TO FAIL at KI-01 (see below)
```
Expected passes: 10, 18, 16, 17, 15, 7, 5 checks. If `npm install` crashes with "Cannot read properties of null (reading 'edgesOut')", use `npm install --legacy-peer-deps --omit=optional --no-package-lock` (a lockfile now exists, so `npm ci --omit=optional` should work). Tests refuse to run if MONGO_URL/POSTGRES_URL/MYSQL_URL/DB_URL are set in the environment.

## 1. Fix the known test bug (KI-01)
In `scripts/smoke8.mjs`, in the first stock test block, change
`assert.deepEqual((await stock.lowStock(ctx)).map((x) => x.stock), []);` to expect `[1]`
(item `a` has stock 1 after `releaseStock`; threshold is ≤2). Re-run `node scripts/smoke8.mjs`; the following orders test (placeOrder rollback, numbering #1001/#1002/#1003, status transitions, cancel returns stock, COD paid-on-delivery) has never run: treat any failure there as a possible REAL bug in `core/orders.ts`/`core/stock.ts` and investigate before editing the test.

## 2. Write smoke8 part D — the assistant takes orders (core/aicare.ts + core/orderChat.ts + plugins/aicare.ts)
Reuse the helper style from `scripts/smoke5.mjs` (`fakeSock`, `msg`, `up`, `online`, `shop()` builder, fake AI with a call log, `aic.sweep(ctx, {ai, now, sleep})`, `must()`), but build the shop with: plugins `[core, menu, business, {...aic.default, schedules: []}]`; settings `{markupPercent:20, roundingStep:100, brandName:'Acme Home', contactLine:'Order: 0901 111 2222', hoursStart:0, hoursEnd:0, shopInfo:'Delivery within Lagos is ₦2,000. Pay by bank transfer.', aiMode:'always', aiTakeOrders:true, deliveryFee:2000, paymentInfo:'GTBank 0123456789 Acme Home'}`; products: kettle `'Kenwood electric kettle 8,000'` (stock 5) and a table; vendor `Shoe Plug`; target group `CUST@g.us`; `recordSent(ctx, kettle.id, 'CUST@g.us', ['GMSG1'])`. Set env `AI_SETTINGS_CACHE_MS=0`. After each customer DM: `await sleep(60)` then `await run(Date.now()+5000)` (always mode waits ~4 s).
Scenarios and expected values (price after 20% + round-up to ₦100: kettle ₦9,600):
1. "I want to buy the kenwood kettle" → reason `order-started`, reply "Great choice! 🎉 *Kenwood electric kettle* is ₦9,600.\nHow many would you like? Send a number, or *cancel*." (model NOT called).
2. "2" → `order-step`: "2 × Kenwood electric kettle noted. What name should I put on the order? Reply with the name, or *ok* to use “Amaka”." 
3. "ok" (must NOT be skipped as a no-reply text) → address prompt incl. "Delivery fee: ₦2,000."
4. Address → summary exactly as in smoke8-B (2 × … — ₦19,200, Delivery ₦2,000, *Total: ₦21,200*).
5. "yes" → `order-confirmed`; reply "✅ *Order #1001 received!*\n2 × Kenwood electric kettle · Total *₦21,200*.\n\n💳 Payment details:\nGTBank…"; order stored (number 1001, total 21200, source ai); kettle stock 5→3; owner notice (message to own JID) contains "🛒 *New order #1001*", "= *₦21,200*", wa.me link; no lead; `aiCalls.length === 0`.
6. Side question mid-order ("is it available in white?") → AI is called (fake reply), answer + "\n\n↩️ Still want to order the Kenwood electric kettle? Reply with the quantity (a number), or *cancel*." and the wizard continues with "1".
7. "cancel" mid-order → `order-cancelled`; draft cleared.
8. Stock 1, quantity "3" → "only 1 is left"; two customers confirming the LAST unit: first gets the order, second "just sold out", item becomes soldout, owner gets one sold-out notice.
9. Item already sold out → `order-soldout` + lead kind order.
10. Customer in a posting GROUP quoting `GMSG1`: "I want to buy" → reply with `https://wa.me/<tenant number>` (no wizard), lead created.
11. Two unusable answers ("banana", "apple") → `order-handoff` + lead.
12. Owner types in that chat mid-order → `hasActiveOrder` false.
13. `.ai test I want to buy the kenwood kettle` → "(test) I would start taking an order for Kenwood electric kettle…", no draft/order/lead created.
14. `aiMode:'away'`: first message waits 90 s (sweep at +95 s), later steps are answered within ~4 s (mid-order quick replies).
15. `aiTakeOrders:false` → old hand-off behavior (already covered by smoke5).

## 3. Write `scripts/smoke9.mjs` — dashboard, reports, broadcast, business plugin
Home numbering: 1 Items, 2 Orders, 3 Posting, 4 AI, 5 Vendor groups, 6 Shop tools, 7 Settings, 8 Refresh. Menu text uses keycap digits (`1️⃣  *Label*`); use a helper that extracts the number for a label from the last message (handle multi-digit keycaps) instead of hard-coding where lists vary.
- Orders: `.menu`→2 lists open orders (`#1001 · Name`, description with status/items/total/ago); open order → detail (status, customer, wa.me, items, total, address); Mark paid (customer chat receives "We’ve received your payment for order #…" when `orderUpdates` on; nothing when off); Mark delivered; Send payment details (only when `paymentInfo` set); Add note; Cancel → confirm screen → stock returned and item back on sale; "Past orders" tab; paging (>6 orders); `.orders` command (opens in own chat, even typed in a group).
- New manual order: search → pick → quantity → name → phone (digits or `-`) → address/"pickup" → order #N created (source manual), stock reserved; failures: no match, out of stock ("Only N left").
- Stock: Shop tools(6) → Stock → item → set stock 3 / 0 (sold out) / stop tracking / mark sold out / back on sale (refused when stock 0).
- Reports: `gatherReport`/`formatReport` with seeded data (post stats via `queue.countSent`, AI stats via aicare counters, products with `createdAt`/`postedAt`, orders paid/delivered/cancelled, leads, low stock) for today and week; `.report` and `.report week`; `maybeSendSummary` (sends once per local day after `summaryHour`, never on a quiet day, respects `summaryEnabled`; call with injected `now`).
- Broadcast: customer DM "subscribe" (broadcast disabled → ignored; enabled → added + confirmation; again → "already"); "STOP" from a subscriber → removed even if disabled; "stop" from a non-subscriber → ignored (falls through); Broadcast screens (toggle, add subscriber, subscribers list/remove, digest preview from items posted in the last 3 days, custom message, send); `createBroadcast` queues one job per subscriber; `broadcastTick`: blocked when disabled/paused/quiet/cap/gap, sends with the unsubscribe line, skips unsubscribed meanwhile, rate-limit pauses 2 h + notice, completion notice once, warm-up cap for a new account.
- Settings screens: delivery fee, payment details, order updates toggle, daily summary toggle, summary hour; AI screen "Take orders" toggle (option 10); Price bands screen end-to-end with the client's table (set → saved → `renderProduct` prices; try a price; clear).
- Stock + orders concurrency: reserve race (already unit-tested in smoke8-C).

## 4. Places in the code to scrutinize (possible real bugs; none confirmed)
1. `core/aicare.ts` order: `inOrder` computed before no-reply skip; check `needsHuman`/`isBargain` are skipped mid-order; `facts[0]?.price !== null && prices.length ? prices[0] : null` for `unitPrice`; `startsOrder` also true for "yes" after an owner offer; `deps.test` branch.
2. `core/orderChat.ts`: question detection uses `text.includes('?')` for steps qty/name/address only; `confirmOrder` when stock changed; drafts keyed `chatId|customerId`; `hasActiveOrder`/`clearOrderDrafts` exported.
3. `plugins/aicare.ts`: `midOrder` wait; owner-typing clears drafts; the business plugin (priority 35) runs BEFORE aicare (40).
4. `ui/businessScreens.ts` `neworder`: phone parse expression is convoluted (`'-'` → `''`), price prompt when the product has no price, `placeOrder` failure messages; `order` screen option list per status; `bcpreview` requires subscribers and `broadcastEnabled`.
5. `core/broadcast.ts`: job state writes (`sending` then final) and the retry path; `finishedCheck` notice.
6. `core/reports.ts`: uses `Product.postedAt` (optional) and `aiSentOn`; local-day bucketing via `localParts`.
7. `core/stock.ts`: `reserveStock` treats vendor-sold-out (`status==='soldout' && !stockSoldOut`) as unavailable.
8. Settings: `priceTiers` merged by shallow `patch` (arrays replace).
9. Any test depending on Home/Settings/AI numbering.

## 5. Docs and release (after all suites are green)
- Add `smoke8`/`smoke9` to the `test` script chain; run `rm -rf data dist && npm test`.
- Update `README.md` (new Home layout, `.orders`, `.report`, price bands, orders/stock/reports/broadcast, new settings, test counts), `.env.example` (BROADCAST_GAP_MIN_SEC=30, BROADCAST_GAP_MAX_SEC=90), `docs/PILOT.md` (stage-6 checks), `docs/DEPLOY.md` (add a Render section if the user confirms the platform).
- Bump `package.json` version to 0.3.0; regenerate lockfile only if dependencies changed.
- Boot-check: `ADMIN_NUMBER=… node dist/index.js` (expect 7 plugins: admin, aicare, business, core, ingest, menu, publish).
- Package `reseller-core-stage6.zip` (exclude node_modules, dist, data, .env; INCLUDE package-lock.json). Update the handover files (CURRENT_PROJECT_STATUS, KNOWN_ISSUES, MASTER_TODO).
- Final message to the user (short, outcome-first): what was added, test counts, what is NOT verified on a real phone, the KI-07 price-band quirk (cost ₦7,000 → ₦9,100 but ₦7,100 → ₦8,900) with the options, and a real-phone checklist for Stage 6.

## 6. Real-phone checklist to give the user for Stage 6
1. Settings → Price bands: paste the client's table; check three real vendor items against hand calculations.
2. Set delivery fee + payment details; enable AI (always) with a friend's phone: place a full order; check owner notice, order list, stock.
3. Mark paid / delivered; confirm the customer receives the update messages.
4. Stock: set 1 on an item, order it, see it sell out; cancel, see it return.
5. `.report` and wait for the evening summary.
6. Broadcast: friend sends "subscribe", then STOP; send a small test broadcast to 1–2 friends.

## 7. Working agreements to keep
Pure logic in `src/lib`; side effects in `core`/`plugins`; plugins thin; tenant-scoped stores only; no secrets in code; strict test waits; tests never touch a real DB; each stage ships as a ZIP with README + honest verification statement; do not rebuild completed stages; never silently drop a planned feature.
