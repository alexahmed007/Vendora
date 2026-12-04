# reseller-bot (multi-tenant core, dashboard, vendor ingestion, posting, AI customer care, deploy kit)

One process, one WhatsApp session per customer ("tenant"). Built on the old bot's store/plugin ideas,
without the economy/games and without single-tenant globals.

## Deploy (Koyeb + MongoDB Atlas)
- `docs/DEPLOY.md`: step-by-step (database, Koyeb service, env vars, first start, updates, memory).
- `docs/PILOT.md`: the checklist for the first real customer: what to test, safe settings, what to send back.
- `npm run doctor`: pre-flight check (admin number, time zone, database write/read test, AI key, memory estimate). Run it before every deploy.
- A configured-but-unreachable database stops the bot (exit 1 with a `[fatal]` line) instead of falling back to local files.
  Production databases are MongoDB (`MONGO_URL`) or PostgreSQL (`POSTGRES_URL`); SQLite/MySQL are optional extras that the Docker image leaves out.
- `GET /health` shows version, storage, uptime, memory and session states (no phone numbers). After each deploy you also get a `🟢 Bot online` message in your own chat.

## Run
    cp .env.example .env              # set ONE database URL (or leave blank for JSON files) and ADMIN_NUMBER (your own number, country code first)
    npm install --legacy-peer-deps    # add --omit=optional to skip DB drivers you don't use
    npm run build
    npm start                         # creates your admin account from ADMIN_NUMBER on first boot and prints its pairing code
Link it (WhatsApp > Linked devices > Link with phone number). From then on, in your own chat:

    .admin                       # numbered admin menu: Customers / Add customer / System (opens in your own chat)
    .admin add acme 2348012345678 "Acme Fashion" 30   # id, number, label, trial days -> the pairing code arrives in this chat
    .admin list | status | pause <id> | resume <id> | extend <id> <days> | restart <id>   # text versions
    .menu                        # each reseller's dashboard: Items, Posting, AI customer care, Vendor groups, Settings
    .source add [name] | list    # add a vendor group: pick it from your own group list (most vendor groups are locked, so you can't type in them)
    .target add [name] | list    # add one of YOUR customer groups to post approved items to (same picker)
    .post stop | start | status | retry    # kill switch and queue status
    .ai on | off | always | status | pause | resume | test <question>   # AI customer care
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
6. Optional: `.menu` -> Vendor groups -> choose a vendor -> **Trust this vendor (auto-approve)**. Only products with a high-confidence parsed price are auto-approved and queued; missing or uncertain prices stay in Items for your review. Turn it off from the same vendor screen.
Photos are never stored: only descriptors, downloaded at posting time. Items older than 30 days are pruned.

## Posting (stage 4)
Approve an item (`.menu` -> Items) and it is queued for every group set under Posting -> Groups to post to (or `.target add`), and for your status if Posting -> Status is on.
- One post at a time per account, a random 45-120s gap after each, a daily limit (default 40; new accounts start at 10/day and grow by 10/day),
  quiet hours (default 23:00-06:00, Africa/Lagos), and a kill switch (`.post stop`, or Posting -> Pause).
- Photos are downloaded from WhatsApp only at posting time, one at a time across all accounts (flat memory), up to 6 per item, caption on the first.
- Retries with back-off; 3 failures in a row pause posting for an hour; a WhatsApp rate-limit pauses it for 2 hours and warns you.
- A crash mid-send never causes a silent double post: the job is marked failed for you to check, then Retry.
- Items that sell out (or whose group was removed) after approval are skipped. Every sent message id is remembered so customer replies can be tied to the product (stage 5).
- Status audience = people who messaged you, contacts WhatsApp announces, and members of your posting groups (WhatsApp gives linked devices no address book). Treat status posting as experimental: try one item and confirm it shows.
- Items with no confident price are skipped by "Approve all"; approve those one by one. Trusted-vendor auto-approval is stricter: it requires a high-confidence parsed price.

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
    npm test    # build + 10 store/auth checks, 17 router/host/menu checks, 16 parsing/ingestion/dashboard/admin checks
                # 17 posting checks, 15 plan-extension/AI-care checks, 7 group-picker checks, 5 deployment checks. (fake sockets + local JSON files; refuses to run if a DB URL is set, ignores .env)

## Not yet tested (needs a real phone)
Real vendor message shapes (album headers, file hashes), real AI answers (model names and quality), how real customers' status/group replies arrive, downloading and re-sending real photos, status posts actually appearing,
whether WhatsApp tolerates the posting pace on a real number, memory per *online* session.
Please send me captions your vendors really use that the preview gets wrong.
