# Runbook: running the platform day to day

For you, the admin. Everything below is done from your own WhatsApp chat (`.admin`) unless it says otherwise.

## Your routine
**Every day (2 minutes):** read the messages the bot sent you overnight (alerts, renewal reminders sent, linked/stopped notices). Open `.admin` → 💰 Billing: anyone ending in the next 7 days or lapsed.
**Every week:** `.admin` → 📈 Activity. A customer listed under "Quiet all week" is running but doing nothing: ask them if they are stuck, before they decide the service is useless.
**Every month:** check `/health` memory at idle; take a database backup (below); look at `.ai check`.

## When the bot messages you
| Message | What it means | Do |
|---|---|---|
| `🔗 Pairing code for *id*` | a new (or re-linking) customer is waiting | send them the code: WhatsApp → Linked devices → Link with phone number. It expires quickly |
| `✅ id (number) is linked and online` | first connection done | nothing: they got a welcome message |
| `⚠️ *id* stopped: plan expired` | their end date passed | normal if they did not renew; once they pay, `.admin pay` (below) starts them again |
| `⚠️ *id* stopped: logged out from WhatsApp` | they unlinked the device on their phone | ask why; `.admin` → customer → Start / resume sends a new pairing code |
| `⚠️ *id* stopped: session taken over by another running instance` | another copy of the bot is using their login | right after a deploy: wait a minute or two. Otherwise find and stop the other copy |
| `⚠️ *id* stopped: pairing code was not used` | the code expired unused | Start / resume for a fresh one when they are ready |
| `⚠️ *id* keeps failing to reconnect` | 5+ failed attempts in a row | usually WhatsApp or the host's network, and it recovers (you get `✅ back online`). If not: `.admin restart id`, then check the logs |
| `🛑 WhatsApp is rate-limiting *id*` | their number sent too much too fast; posting is paused for 2 hours | do nothing for 2 hours. Then ask them to lower their daily limit and widen the gaps (`.menu` → Posting → Limits). Repeats mean the number is at risk |
| `🧠 Memory is high` | over the soft limit; no new sessions are admitted | check `/health`; lower `MAX_SESSIONS` or use a bigger instance |
| `🔴 Memory hit the hard limit` | the bot is restarting itself | customers reconnect on their own. If it repeats, you need more memory or fewer sessions |
| `📨 Renewal reminders sent: …` | the bot reminded those customers | nothing; follow up if they go quiet |
| `⚠️ Reminder not delivered: …` | the number could not be messaged | check the number in `.admin` → customer |
| `📣 Notice sent to X of N` | your notice finished | if some failed or did not go, send again to the rest |

## Plans, payments and renewals
- **Add a customer:** `.admin` → ➕ Add customer (id, number, business name, trial days). A pairing code arrives in your chat. Before that, send them the message in [ONBOARDING.md](ONBOARDING.md).
- **They paid:** `.admin pay <id> <amount> [days=30] [note]`, or `.admin` → Customers → them → 💳 Record payment. It records the money, adds the days and starts them if they had lapsed. An active plan adds on top of its end date; a lapsed plan restarts from today (the lapsed days are not billed). The first payment turns a trial into a monthly plan.
- **Extend without a payment** (a gift, a goodwill week): `.admin extend <id> <days>`.
- **Reminders:** 3 days before, 1 day before, and once after a plan ends, from your own number, never between 21:00 and 08:00 (`TIMEZONE`), at most 5 per run, spaced out. Paused customers and the control account are never messaged. Turn them off with `REMINDERS=off`. A reminder is sent once per end date: a payment moves the date and starts a fresh set.
- **Delete a customer and their data** (they leave, or ask for deletion): `.admin delete <id>` explains what will go and tells you the exact line to send to confirm (`.admin delete <id> DELETE`); or `.admin` → Customers → them → 🗑 Delete customer and data and type their id. It pauses them, signs their linked device out of WhatsApp, empties every table that belongs to them (checked by reading each back) and removes their record. It is permanent. What it does NOT remove: your payment records for them (your accounts: amounts, dates, your note), old database backups, and anything an AI provider already received when the assistant answered their buyers. If the device could not be signed out, tell them to remove it under WhatsApp → Linked devices. If something fails halfway the record stays (paused) and you can simply run the command again.
- **Pause someone** (non-payment, a dispute): `.admin pause <id>`. `resume` starts them again, but an expired plan must be extended first.
- **Message everyone** (maintenance, a new feature): `.admin` → 📣 Message customers. It shows you who will get it and asks for `yes`. It goes to live customers, ones waiting to link, and ones who need to re-link; not to paused or expired customers. If the bot restarts while it is sending, the rest are NOT sent: you get a summary of who was reached, so send again to the others.

## Backups
The database is the platform: customer records, payments, settings, catalogs, orders and every WhatsApp login.
- **Atlas free (M0) clusters have limited built-in backup**, so take your own: from your own computer, `mongodump --uri "<your MONGO_URL>" --out backup-YYYY-MM-DD`. Do it weekly and after adding customers. Keep it somewhere private: it contains login keys for your customers' WhatsApp numbers, so treat it like a password.
- **Restore** only if the database is lost: `mongorestore --uri "<new url>" backup-folder`. Restored WhatsApp keys can be out of date; expect to re-link some customers (Start / resume gives each a new code). Their settings, catalogs and orders come back.
- Test a restore into a throwaway database once, before you need it.

## Moving to a different host
1. Set up the new host with the same environment variables (same `MONGO_URL`, same `ADMIN_NUMBER`).
2. **Stop the old one first** (never run both): two copies throw each other's WhatsApp logins out and can get numbers flagged.
3. Start the new one. Customers reconnect without re-linking because their logins live in the database.

## Changing keys and secrets
- Rotate an AI key: change `GROQ_API_KEY` / `GEMINI_API_KEY` on the host and redeploy; check with `.ai check` in your own chat.
- If the database password leaks: change it in Atlas, update `MONGO_URL`, redeploy.
- Never paste `.env` contents or keys into a chat or a ticket.

## When a customer says "it's not working"
1. `.admin` → Customers → them: status, session state, plan date. Expired? `.admin pay`. `needs_relink`? Start / resume.
2. `.admin status`: is their session online? If not, `.admin restart <id>`.
3. Ask them to type `.ping` in their own chat. No answer, but the session is online: ask them for the exact message and the time, then check the logs around it.
4. For the assistant: `.ai check` (in your own chat) must show at least one ✅. Common cause: an AI key out of credit.
5. For posting: `.menu` → Posting shows whether it is paused (rate limit, repeated failures) and why.

## Know what you hold
- Orders are kept until the customer is deleted; leads for 30 days; the assistant's own log keeps the last 50 replies; catalog items age out after 30 days.
- Deleting a customer removes all of that (see above), but your **database backups** keep a copy until you delete those backups. Keep backups for a limited time and say so in your terms.
- Delete leaves an empty table or two behind in the database for that customer (no data, just the empty container).
