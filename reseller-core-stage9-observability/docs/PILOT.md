# Pilot checklist (first real customer)

Goal: find out what breaks with real phones, real vendors and real photos, without risking her WhatsApp number.
Stages 3 to 5 have only been tested with simulated messages. Expect surprises, and write them down.

## Before you start
- Run `npm run doctor` (see docs/DEPLOY.md) and deploy.
- Tell her plainly (suggested message): "This service links to your WhatsApp like WhatsApp Web. WhatsApp can limit numbers that send too much too fast, so we start slowly and keep limits low. Please use a number you can afford to have restricted, and keep your phone online."
- Add her: `.admin add <id> <her-number> "<business name>" 14` (a 14-day trial). The pairing code arrives in your chat; send it to her. She links it under Linked devices.

## Safe settings for the first days (she sets these in `.menu`)
- Posting → Limits: daily limit **10**, gaps **90 to 180** seconds. (New numbers are held to 10/day anyway.)
- Posting → Status: **OFF** until normal posting works.
- AI customer care: **OFF** until posting works.
- Settings: her contact line, markup %, rounding.

## Day 1: intake
1. She types `.ping` in her own chat → pong.
2. `.menu` → Vendor groups → ➕ Add vendor groups → pick 1 or 2 vendor groups from the list.
3. Wait for vendors to post (about 20 seconds after a post), then `.menu` → Items.
4. For 10 items compare, side by side: the vendor's original post vs the preview ("vendor price → your price" and "what your customers will see").
   **Write down every wrong one**: wrong price, vendor number left in, two products merged into one, a photo missing.

## Day 2: posting
1. She makes a test group with 2 or 3 friends and types `.target add` there (or picks it under Posting).
2. Approve **3** items. Watch the test group: photos arrive in order, the caption has her price and contact line, and no vendor number.
3. Turn Status ON for one item only; ask a friend whether they can see it. (This is the least certain part: status audiences depend on what WhatsApp reveals to a linked device.)
4. Stop immediately if WhatsApp shows any warning, or the bot reports a rate limit. Then tell me.

## Day 3: the assistant
1. In `.menu` → AI customer care → Shop info: delivery, payment, location.
2. `.ai test how much is the <item>?` Try a few: a price, something not in the post (a size), "last price?", "I want to buy".
3. Mode **away**. A friend DMs her; she doesn't answer; after the wait the assistant should reply. With *Take orders* ON (default) an order request starts the quantity/name/address questions; with it OFF it arrives as a lead.
4. A friend replies to a post in her test group, and to her status.

## Day 4: orders, stock, reports (stage 6, never yet tried on a real phone)
1. Settings → Price bands: paste her table; check three real vendor items against a hand calculation. Tell her how the edges behave: a dearer item never sells for less than a cheaper one, so just above a band's top the price stays level for a short stretch (with her table, costs ₦7,000 to ₦7,280 all sell at ₦9,100) before the lower percentage takes over. Ask her whether that is acceptable.
2. Set Delivery fee and Payment details. AI mode *always*, friend's phone: place a full order (quantity, name, address, yes). Check her private notice, `.orders`, and the stock count.
3. Mark paid / delivered; the friend should receive the update messages.
4. Stock: set 1 on an item, order it, watch it sell out; cancel the order and watch it come back.
5. `.report`, and wait for the evening summary.
6. Broadcast: turn it ON, friend sends "subscribe", then "STOP". Then re-subscribe and send a tiny test broadcast to 1–2 friends only.

## Checks added after the first round
- With the assistant ON, have a friend message "Good morning" / "call me": nothing should come back and no lead should appear. Then "how much is the kettle?": it should answer.
- AI customer care → last option *Answers* switches between shop-only and everyone.
- A trial that has ended must show "expired" within 2 minutes and Start/Restart must refuse it until you Extend.

## AI check
In your own chat type `.ai check`. At least one line must show ✅. If not, send me the whole reply.

## What to send me
- The `[boot]` line and any `[fatal]`, `[halted]`, `ai reply blocked`, or `post failed` lines from the logs.
- Screenshots of anything wrong, and the vendor caption that was parsed wrongly (change the digits if you prefer).
- If a menu reply is ignored: set `MENU_DEBUG=true`, repeat it, and send the log lines.
- Memory: `rssMb` from `/health` at idle and while posting.

## Done when
- 20+ vendor posts parsed with no wrong price (or the wrong ones are understood and fixable).
- A day of posting at her limits with no WhatsApp warnings.
- The assistant answered real questions correctly and took (or handed over) orders for her; an order, a stock change and a report were checked against reality.
