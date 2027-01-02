# reseller-bot (multi-tenant core, dashboard, vendor ingestion, posting, AI customer care, deploy kit, orders & business tools)

One process, one WhatsApp session per customer ("tenant"). Built on the old bot's store/plugin ideas,
without the economy/games and without single-tenant globals.

## Deploy (Koyeb + MongoDB Atlas)
- `docs/DEPLOY.md`: step-by-step (database, Koyeb service, env vars, first start, updates, memory).
- `docs/DEPLOY_RENDER.md`: the same for Render (instance type, health check, overlapping deploys, troubleshooting).
- `docs/RUNBOOK.md`: day-to-day running: what each alert means, plans and payments, backups, moving hosts, "it's not working".
- `docs/ONBOARDING.md`: the welcome message and terms (template) for a new customer.
- `docs/PILOT.md`: the checklist for the first real customer: what to test, safe settings, what to send back.
- `docs/MONITORING.md`: connect an outside monitoring service to `/metrics` (Prometheus text, `METRICS_TOKEN`, alert rules, dashboard panels) and use the built-in web dashboard.
- `npm run doctor`: pre-flight check (admin number, time zone, database write/read test, AI key, memory estimate). Run it before every deploy.
- A configured-but-unreachable database stops the bot (exit 1 with a `[fatal]` line) instead of falling back to local files.
  Production databases are MongoDB (`MONGO_URL`) or PostgreSQL (`POSTGRES_URL`); SQLite/MySQL are optional extras that the Docker image leaves out.
- `GET /health` shows version, storage, uptime, memory and session states (no phone numbers). After each deploy you also get a `🟢 Bot online` message in your own chat.
- `GET /metrics` shows counters, problem counts, live memory and session counts as JSON (`?format=prom` for Prometheus text). No phone numbers. Set `METRICS_TOKEN` to require the token on `/metrics`.
- `GET /dashboard` is the web dashboard. Send `.web` in your own chat to get a one-time login code, then open the page. Read-only: overview, items, orders; the admin also sees customers and problems.

## Run
    cp .env.example .env              # set ONE database URL (or leave blank for JSON files) and ADMIN_NUMBER (your own number, country code first)
    npm ci                            # exact versions from package-lock.json (use npm install only when changing dependencies); add --omit=optional to skip DB drivers you don't use
    npm run build
    npm start                         # creates your admin account from ADMIN_NUMBER on first boot and prints its pairing code
Link it (WhatsApp > Linked devices > Link with phone number). From then on, in your own chat:

    .admin                       # numbered admin menu: Customers / Add customer / System (opens in your own chat)
    .admin add acme 2348012345678 "Acme Fashion" 30   # id, number, label, trial days -> the pairing code arrives in this chat
    .admin list | status | problems | pause <id> | resume <id> | extend <id> <days> | restart <id>   # text versions
    .menu                        # each reseller's dashboard: Items, Posting, AI customer care, Vendor groups, Settings
    .source add [name] | list    # add a vendor group: pick it from your own group list (most vendor groups are locked, so you can't type in them)
    .target add [name] | list    # add one of YOUR customer groups to post approved items to (same picker)
    .post stop | start | status | retry    # kill switch and queue status
    .ai on | off | always | status | pause | resume | test <question>   # AI customer care
    .web                         # one-time login code for the web dashboard (/dashboard)
    .ping  .help

Extending a plan: an expired plan restarts from the moment you extend (the lapsed days aren't billed) and the session starts at once;
an active plan adds the days on top of its current end date.

## How vendor posts become items (stage 3)
1. `.menu` -> Vendor groups -> ➕ Add vendor groups, and pick the vendor's group from your own list of groups (🔒 = only admins can post, which is how most
   vendors run theirs; those are listed first, and groups seen posting priced photos are ranked higher). Nothing is typed in the vendor's group.
   Shortcut: `.source add kitchen` from your own chat (one match is added straight away, several open the filtered list). `.source add` inside an unlocked group still works.
2. New posts there are collected per vendor: photos/videos + caption (also a caption sent after the photos) become one item.
   Products posted back to back (even forwarded 1s apart, each with its own caption) are split; an album header closes a group early. Waits ALBUM_QUIET_MS (20s) for stragglers.
3. The price is read from the caption: ₦ # N NGN $ k, "price"/"each", dot style "8.000", plain "8,000", or just a number at the end of an "item name 8000" line. Sizes, quantities, years, % and phone numbers are not prices.
   Wholesale beats retail; "was" and ~struck~ prices are ignored. No price or a shaky guess flags the item for review.
4. A re-posted photo (same WhatsApp file hash) updates the existing item instead of duplicating it; a quoted "sold out" marks it sold out.
5. `.menu` -> Items shows "vendor price -> your price" and exactly what customers will see: vendor phone numbers, links, handles and
   promo lines removed, every price replaced by yours, your contact line added. Rendered from your CURRENT settings.
Photos are saved in the bot's database when an item arrives (photos only, up to `STORED_MEDIA_MB` per item, default 6 MB), so posting does not depend on WhatsApp's link. Videos are not saved and still use the WhatsApp link. A saved copy is deleted as soon as the item is posted (or ignored, or pruned). Items older than 30 days are pruned.

## Posting (stage 4)
Approve an item (`.menu` -> Items) and it is queued for every group set under Posting -> Groups to post to (or `.target add`), and for your status if Posting -> Status is on.
- One post at a time per account, a random 45-120s gap after each, a daily limit (default 40; new accounts start at 10/day and grow by 10/day),
  quiet hours (default 23:00-06:00, Africa/Lagos), and a kill switch (`.post stop`, or Posting -> Pause).
- Photos are posted from the saved copy first (one photo at a time across all accounts, flat memory), up to 6 per item, caption on the first. A video, or a photo that was too big to save, is downloaded from WhatsApp at posting time as before.
- A temporary error is tried again, up to 3 tries in all (after 2 and 10 minutes). If the third try fails, the job leaves the queue and you are told.
- A photo/video that is no longer on WhatsApp (the link expired, or the vendor deleted the post), a group that refuses the post, or a file that is too large cannot be fixed by retrying: that job leaves the queue at once, you are told, and the item goes back to Approved with the reason on it.
- 3 temporary failures in a row pause posting for an hour; a WhatsApp rate-limit pauses it for 2 hours and warns you.
- A crash mid-send never causes a silent double post: the job is marked failed for you to check, then Retry.
- Items that sell out (or whose group was removed) after approval are skipped. Every sent message id is remembered so customer replies can be tied to the product (stage 5).
- Status audience = people who messaged you, contacts WhatsApp announces, and members of your posting groups (WhatsApp gives linked devices no address book). Treat status posting as experimental: try one item and confirm it shows.
- Items with no confident price are skipped by "Approve all"; approve those one by one.

## AI customer care (stage 5)
Turn it on with `.ai on` or `.menu` -> AI customer care. It is OFF by default and needs an AI key on the server (see .env.example).
- **DMs:** "away" mode waits for you to answer first (90s by default) and answers at once when you're closed; "always" answers everyone.
  It stays quiet in a chat while you're typing there (30 min), and after it hands a customer to you.
- **Posts in your groups:** only customers who reply to (quote) one of the posts the bot sent, in a group you post to. Group chatter is never answered, and vendor groups never.
- **Status:** replies to your status are matched to the item posted.
- **Always from your items:** the model is given only the item the customer means (found from the post they replied to, or from their words), your Shop info,
  and your hours. It never sees the vendor's name or price.
- **Safety net:** every reply is checked. An invented price, a leak of "wholesale/vendor/supplier" or a vendor's name, "as an AI", or an over-long reply is
  replaced with "let me confirm with the owner", and you get a lead.
- **Hands over to you, no model involved:** wants to order or pay, "last price", "speak to the owner", complaints, photos/voice notes. You get a private
  notice with a wa.me link; Leads are in the dashboard. "Yes please" after it offered to tell you counts as an order.
- **Limits:** a daily cap per reseller, a per-customer hourly cap, groups spaced 8s apart and capped, at most 2 model calls at once across the server.
- `.ai test <question>` shows what it would say, privately, sending nothing.
- Providers (tried in order): AI_BASE_URL+AI_API_KEY (any OpenAI-compatible), GROQ_API_KEY, GEMINI_API_KEY. Keys are YOURS; cost is capped by the per-reseller daily limit.

## Orders & business tools (stage 6)
Home menu: 1 Items · 2 Orders · 3 Posting · 4 AI customer care · 5 Vendor groups · 6 Shop tools · 7 Settings · 8 Refresh.

- **Price bands** (Settings → Price bands): a different markup by the vendor's price, typed in one message. A percentage (`1000-7000 add 30 percent`, `20000 upward 21 percent`) or an **exact profit** (`1000-5000 add ₦1500`, `5001-10000 add 2k`, `10001 upward add 3000`); you can mix both. An exact-profit band means price = vendor price + amount, never rounded. A bare number above 500 is an amount; up to 100 a percentage; 101–500 with no ₦ or % is asked, not guessed. A vendor's own markup still wins; bands replace the flat markup. Note: a dearer vendor item never sells for less than a cheaper one, so just above a band's top the price stays level for a short stretch (with the client's table, costs ₦7,000 to ₦7,280 all sell at ₦9,100) until the next percentage catches up; the Price bands screen explains it and "Try a price" says "held level" inside that stretch.
- **The assistant takes orders** (AI customer care → Take orders, private chats only): quantity → name → address (or "pickup") → summary → "yes". Fixed questions, no model; a side question is answered and the customer is steered back; "cancel" works at every step; two unusable answers hand over to you. In a group it sends the customer to your private chat. Confirmed orders reserve stock, notify you with a wa.me link, and send your payment details if you saved them.
- **Orders** (`.menu` → Orders, or `.orders`): open/past orders, detail, Mark paid / delivered (the customer is told when *Order updates* is on), Send payment details, Add a note, Cancel (returns stock), and **New order** for sales you took yourself (use the international number, e.g. 2348031234567, not 0803…).
- **Stock** (Shop tools → Stock): set a count per item; reaching 0 marks it sold out by itself and more stock puts it back on sale; untracked items are never limited.
- **Reports** (Shop tools → Reports, or `.report [today|week]`) and an **evening summary** after the hour you choose (once a day, only if something happened or orders are still open).
- **Broadcast list** (Shop tools → Broadcast list): off by default. Only customers who reply "subscribe" are on it; "STOP" always works; messages go out one at a time, slowly (30–90 s apart, `BROADCAST_GAP_MIN_SEC/MAX_SEC`), under a daily cap with the same warm-up, quiet hours and kill switch as posting, each ending with the unsubscribe line.
- **Who the assistant answers** (AI customer care → *Answers*, last option): *Shop questions only* (default) or *Everyone*. In shop-only mode a new private chat is answered only if it is about the shop (names one of your items, or uses shop words like price / how much / available / deliver / order / warranty / "una get…"); "Hello", "Good morning dear", "Tried calling you back" and a first bare photo or voice note are ignored with no reply and no lead. Once a real conversation is under way, follow-ups work as normal. WhatsApp Channels and broadcast lists are never treated as customers. `.ai pause` / `.ai resume` typed in a chat still mutes or unmutes that one chat.
- **Plans:** an expired trial/plan is never started or revived by Start/Restart (extend it first), is stopped by a check every 2 minutes (and right after boot), and is stopped if it reconnects after its end date.
- Item names shown to customers and in orders/digests never contain a price (neither the vendor's nor yours).

## Logo watermark and duplicate photos (stage 8d)
Image work uses **sharp** (a native image library). It is a real dependency, pinned exactly; the Docker image adds its linux-x64 build explicitly because npm files it under optional packages.

- **Logo watermark** (Settings → Logo watermark, last option): send your logo as a photo in your own chat (PNG with a clear background looks best; it is shrunk to fit 512×512). Saving it turns the watermark on. Every PHOTO you post afterwards (to groups and to Status) gets the logo in the bottom-right corner, about a fifth of the width, with a small margin; the photo keeps its format (JPEG stays JPEG, PNG stays PNG). Videos are never changed. You can switch it on/off, change the logo or remove it. A photo that cannot be decoded is posted unchanged: a bad image never blocks a post. The logo is stored per customer in its own table (`assets`, included in `.admin delete`).
- **Duplicate photos** (always on at intake): when a vendor post arrives, the first photo is fingerprinted (a 64-bit difference hash) and compared with every item already in the catalog (`PHASH_MAX_DISTANCE`, default 8 bits of 64).
  - The **same vendor** posts the same picture again, re-compressed or re-uploaded (different WhatsApp file hash): it is a re-post of the existing item (price history and `reposts` updated), not a second item.
  - A **different vendor** posts the same picture: the new item is created normally but flagged as a **possible duplicate** — marked ⚠️ in New items, the item screen names the vendor whose item it looks like, and auto-approve never queues it. You decide: approve it or ignore it.
  - A picture that is clearly different is untouched; if the photo cannot be downloaded or decoded, the item is created without a fingerprint, as before.
  - Cost of the check: the first photo of each new vendor post is downloaded once at intake (behind the same one-image-at-a-time gate as posting) to read its fingerprint; that same photo is saved to the database for posting (see Posting).

## Web dashboard and external monitoring (stage 9, part 2)
- **Web dashboard** at `/dashboard`, served by the bot itself on the same port. No outside scripts, no extra dependency. Send `.web` in your own chat with the bot: it replies with a one-time code (`XXXX-XXXX`, 10 minutes, any case, works once). Typing the code on the page gives a login for 12 hours. Codes and login tokens are stored hashed (SHA-256).
  - An owner sees only their own shop: today and 7-day figures (orders, money in, posts, AI replies, new items, new leads), posting queue state, low stock, items with the selling price under current settings (never the vendor's price), and orders (no customer phone numbers).
  - The platform admin (control tenant) also sees the customers list (status, plan end, session online) and the problems list (counts, latest warnings/errors, memory).
  - The page is read-only. It needs no password; without a fresh code from WhatsApp there is no way in. Failed logins are limited to 10 tries per 10 minutes per address. `WEB_DASHBOARD=off` turns the page and its API off. Set `PUBLIC_URL` so the `.web` reply shows the full link.
  - Deleting a customer removes their code and web sessions. Admin rights follow the account: only a code issued to the control tenant's owner gives the admin views.
- **External monitoring** (`docs/MONITORING.md`): `GET /metrics?format=prom` now also has `reseller_problems_total{level}`, `reseller_memory_limit_soft_bytes` / `_hard_bytes`, and one `reseller_tenant_online{tenant="id"}` gauge per customer (ids only, no phone numbers). Set `METRICS_TOKEN` to require `Authorization: Bearer <token>` or `?token=<token>` on `/metrics`; `/health` stays open for the host's health check. `docs/MONITORING.md` has a scrape setup, alert rule examples and dashboard panels. No outside service was connected from this workspace; the steps follow the services' public docs.

## Problems, metrics and memory (stage 9)
You can see what is going wrong without reading raw server logs.

- **Admin menu → 🩺 Problems** (appended last, option 8, so the earlier administration options keep their numbers) and **`.admin problems`**: counts since start (messages, commands, posts sent/failed, AI replies/failures), warnings and errors, memory, and the latest 8 warnings/errors with time, customer id and event. The full list holds the last 50; it is kept in memory only and resets when the bot restarts. `.admin status` also shows the warning/error counts.
- **`GET /metrics`** returns JSON: counters (messages, commands, posts, items, AI replies, reconnects, alerts, errors, warnings), problem counts, live memory (rss, heap used/total, external), session counts and the memory limits. `GET /metrics?format=prom` returns the same figures as Prometheus text for a dashboard. Like `/health` it has no login and exposes no phone numbers or message text.
- **Structured logs**: set `LOG_FORMAT=json` and every bot log line becomes one JSON object: `{ts, level, event, msg, ...fields}`, with `tenant`, `plugin`, `productId`, `jobId`, `error` and so on where they apply. Event names include `boot`, `session.online`, `session.closed`, `session.reconnecting`, `session.halted`, `post.sent`, `post.failed`, `item.created`, `item.repost`, `ai.reply`, `ai.handoff`, `ai.error` and `plugin.error`. The default stays the old plain `[tag] message` text; `LOG_LEVEL` still only silences or enables the Baileys library's own logs.
- **`npm run profile`** (or `node --expose-gc scripts/profileMemory.mjs 0 1 2 3 5`) opens that many real Baileys sockets (unlinked) with one fully warmed tenant runtime each and prints RSS, heap used, per-session cost and how many sessions fit under `MEM_SOFT_MB` / `MEM_HARD_MB`. Measured in the build workspace on Node 24 (2026-12-26): about 186MB base with no sockets (about 246MB for the full bot with plugins) and **about 14MB per unlinked session**. **Real host** (user's host, 2026-12-26, `/metrics`): 174.4MB RSS (heap used 52.5MB) with 2 linked sessions online of 4, no errors or warnings, under the 380MB soft limit (hard 500MB on this host). That is lower than the doctor's rough estimate of `200 + 30 × MAX_SESSIONS` MB (320MB for 4 sessions), which stays a guard only. Unlinked sockets use less than linked, busy ones (Signal keys, traffic, photo spikes), so keep checking `/health` `rssMb` and `/metrics` when all sessions are busy and after a full day. With the defaults on a 512MB host (`MAX_SESSIONS=3`, soft 380, hard 460) there is room to spare.

## AI keys and models
Set `GROQ_API_KEY` and/or `GEMINI_API_KEY` (or `AI_BASE_URL` + `AI_API_KEY` + `AI_MODEL` for any OpenAI-compatible service) in the host's environment: just the key, no quotes or spaces. Leave `GROQ_MODEL` / `GEMINI_MODEL` unset to use the built-in lists of current models (providers retire models: Groq's llama-3.3-70b-versatile and Gemini's 2.5-flash both stopped working in 2026). Type **`.ai check`** in your own chat to test every provider and model live; it shows the provider's own error and what to change.

## Layout
    src/core/sessionManager.ts   one socket per tenant: backoff + jitter, safe teardown, pairing, plan enforcement
    src/core/pluginHost.ts       loads plugins (dynamic import), commands, hooks, per-tenant schedules
    src/core/router.ts           messages.upsert -> ordered per-tenant queue, per-tenant dedupe, offline catch-up
    src/core/message.ts          IncomingMessage: unwrapped content, @lid resolution, owner flags, reply()
    src/core/tenantContext.ts    what plugins receive: live getSock(), scoped stores, bounded caches
    src/core/dbAuthState.ts      Baileys auth in the DB (strict reads: a DB error can never mint new creds)
    src/core/memoryGuard.ts      soft limit closes admission, hard limit shuts down gracefully
    src/ui/menuSession.ts        numbered menus in the old bot's USSD style (keycaps, dividers) + free-text prompt styling
    src/ui/appUi.ts              screen engine (runApp) + askText / askNumber
    src/lib/                     pure logic, no WhatsApp/DB: priceParser, captionCleaner, pricingEngine, albumGrouper, stockSignals, mediaInfo
    src/lib/postingPolicy.ts     warm-up ramp, daily cap, quiet hours, gaps (pure)
    src/core/catalog.ts vendors.ts render.ts settings.ts    items, vendor sources, caption/price preview, per-reseller settings
    src/core/queue.ts publisher.ts sender.ts targets.ts audience.ts approve.ts   the posting pipeline
    src/lib/productSearch.ts replyGuard.ts aiPrompt.ts      find the item, check replies, build the prompt (pure)
    src/core/ai.ts aicare.ts leads.ts                       model providers + failover, the care engine, leads and the reply log
    src/plugins/                 core, admin (menu), menu (dashboard), ingest (vendor posts), publish (posting), aicare (customer care). Add a file here to add a plugin.
    src/core/stock.ts orders.ts orderChat.ts reports.ts broadcast.ts   stock counts, orders, the order conversation, reports, the broadcast list
    src/lib/orderFlow.ts tierText.ts productTitle.ts                   order state machine, price-band text, item names (pure)
    src/ui/businessScreens.ts    orders / new order / stock / reports / broadcast / price-band screens;  src/plugins/business.ts  .orders .report, subscribe/STOP, summary + broadcast timers
    src/store/                   pluginStore (patched), tenantStore (table-per-tenant), tenants registry

## Writing a plugin (src/plugins/example.ts)
    export default definePlugin({
      name: 'example', priority: 100,
      commands: [{ name: 'hi', access: 'owner', run: async (c) => { await c.reply('hi'); } }],
      onMessage: async (m) => { /* every non-command message; return true to stop later hooks */ },
      schedules: [{ name: 'sweep', everyMs: 60_000, run: async (ctx) => { /* ctx.store('x'), ctx.getSock() */ } }],
    });

## Behaviours worth knowing
- Customers never reach owner commands: an unauthorised command is ignored and handled as a normal message.
- Messages are processed in arrival order, one at a time per tenant (vendor albums stay in sequence).
- Messages delivered while the bot was offline ("append") are processed if from others and < 6h old, with m.isCatchUp = true.
  Don't auto-reply to catch-up DMs.
- Menus are numbered text (no WhatsApp buttons): reply to the menu with a number, or just type the number; 0 closes. Typed answers to questions
  work either by swipe-replying the question or by typing in the same chat, including when WhatsApp calls your own chat by a LID.
  Reopening `.menu` replaces the old session. Menus and wizards run in the background, so other messages and commands are never held up.
- `.menu` and `.admin` always answer in the owner's own chat, even when typed in a group, so private settings
  and customer lists are never posted to other people.
- A reply ignored? Set MENU_DEBUG=true: the log shows chat id, sender and quoting of every message that arrives while a menu is open.

## Tests
    npm test    # build + 10 store/auth, 18 router/host/menu, 16 parsing/ingestion/dashboard/admin, 17 posting, 15 plan-extension/AI-care,
                # 7 group-picker, 5 deployment, 22 stage-6 (price bands, order flow, stock, orders, assistant takes orders) and
                # 19 stage-6 part 2 (subscribe/STOP, first-connection welcome, expired plans, broadcast engine, reports, summary, every new dashboard screen), 7 stage-7 part 1 (payments, renewal reminders, Billing screens) and 5 stage-7 part 2 (alerts, platform activity, notices to customers) 5 delete-customer, 7 stage-8a (auto-approve, set hour, caption header/footer), 5 multi-item orders, 5 Status/DM intake 8 stage-8d (logo watermark, duplicate photos) 5 stage-9 (metrics, structured logs, Problems screen, `/metrics`) and 3 stage-9 part 2 (web dashboard, login codes, `METRICS_TOKEN`) = 179 checks.
                # (fake sockets + local JSON files; refuses to run if a DB URL is set, ignores .env)

## Not yet tested (needs a real phone)
Stage 8d (logo watermark, duplicate-photo detection) has only been run on made-up images with fake sockets: real vendor photos (size, EXIF rotation, odd formats), how the logo looks on real product photos, and how well the 8-bit distance separates real look-alike listings from different products are all unverified on real posts.
Everything in stage 6 (order conversation with real customers, payment/delivery messages, broadcast delivery and opt-in, the evening summary) has only been run against fake sockets.
Real vendor message shapes (album headers, file hashes), real AI answers (model names and quality), how real customers' status/group replies arrive, downloading and re-sending real photos, status posts actually appearing,
whether WhatsApp tolerates the posting pace on a real number, memory per *online* session.
Please send me captions your vendors really use that the preview gets wrong.
Stage 9 memory profiling used unlinked Baileys sockets on the sandbox: memory per linked, busy session on the production host is still unmeasured (watch `/health` `rssMb` and `/metrics`).
