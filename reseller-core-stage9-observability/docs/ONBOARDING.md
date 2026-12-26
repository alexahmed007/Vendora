# Onboarding a new customer

The words to use, so every customer starts with the same expectations about risk, data and money.
**The terms below are a plain-language template, not legal advice.** Have them checked for your country before you rely on them.

## Steps
1. Send them the **welcome message** (below) and wait for a yes.
2. Ask for: the WhatsApp number they will link, their business name, and which vendor groups they buy from.
3. `.admin` → ➕ Add customer: id (short, lowercase), number, business name, trial days. Give a trial of 7–14 days.
4. A pairing code arrives in *your* chat. Send it to them with: "WhatsApp → Linked devices → Link a device → Link with phone number instead → enter this code." Codes expire fast, so do it when they are ready with their phone.
5. When they link, they get a welcome in their own chat and you get `✅ … is linked and online`.
6. Day 1: help them pick their vendor groups in `.menu`; set their markup. Start with the safe settings in [PILOT.md](PILOT.md) (10 posts a day, long gaps, Status and the assistant OFF until posting works).
7. Before the trial ends the bot reminds them automatically (3 days, 1 day). When they pay: `.admin pay <id> <amount>`.

## The welcome message (copy and edit)
> Hi {name}! Here's how {PLATFORM_NAME} works, so there are no surprises.
>
> • It links to your WhatsApp the same way WhatsApp Web does. It reads the vendor groups you choose, prepares your items with your prices, and posts them to your groups and status at a slow, human pace. If you switch on the assistant, it answers your customers' questions and can take orders for you.
> • **Risk:** WhatsApp can limit or ban a number that sends too much too fast, or that it decides is automated. We keep the limits low and the gaps long to protect you, but we can't promise your number will never be restricted. Please use a number you can afford to have restricted, and keep your phone online.
> • **Your data:** we store your shop settings, the items from your vendors, your customers' phone numbers and messages as far as the service needs them to work (orders, leads, a short log of the assistant's replies), and the login that links your WhatsApp. When the assistant answers a customer, that customer's message is sent to an AI provider to write the reply.
> • **Price:** {price} per month. Your first {days} days are a trial. Before your plan ends we'll remind you, and if it ends the bot stops posting and answering until you renew.
> • You can stop any time: just tell me, and unlink the device on your phone (WhatsApp → Linked devices).
>
> OK to go ahead?

## Terms of use (short form)
1. **What the service is.** An assistant that connects to your WhatsApp number to collect items from vendor groups you choose, prepare them with your prices, post them where you choose, and, if you switch it on, answer your customers.
2. **Your account and number.** You must have the right to use the number and to post the vendors' items and photos. You are responsible for what is posted and said from your number.
3. **Platform risk.** WhatsApp's rules are WhatsApp's, not ours. Using any tool that connects to WhatsApp carries a risk of limits or a ban. We reduce it (limits, gaps, quiet hours) but do not guarantee your number will not be restricted, and we are not liable for loss from that.
4. **The assistant.** Replies are written by an AI and can be wrong. Check orders and prices that matter. You can switch the assistant off at any time.
5. **Your data.** We store what the service needs to run it (see the welcome message) and use it only to run it for you. Your customers' messages are sent to an AI provider when the assistant replies. We do not sell your data. You can ask us to delete your account at any time: we then delete your login, settings, items, orders, leads and your customers' numbers from our system and sign our connection out of your WhatsApp. We keep a record of your payments (amount and date) for our accounts. Database backups are kept for [say how long] and then deleted; messages already sent to an AI provider to write replies cannot be recalled. [Check this against your own backup habits before you promise it.]
6. **Payment and renewal.** The plan runs until the date we tell you. We remind you before it ends. When it ends the service stops until you renew. Payments are for the period paid; [your refund rule here].
7. **Stopping.** You can stop at any time by unlinking the device. We can pause or stop the service if the terms are broken or payment is overdue.
8. **Changes.** We may update the service and these terms and will tell you in advance of anything that matters.

Fill in the square-bracket parts yourself. If you have customers in a country with data-protection rules (for example Nigeria's NDPA), check what you must do about notices, deletion and records.

## What the bot sends your customers on its own
- On first connection: a short welcome in their own chat.
- Before and after their plan ends: renewal reminders from *your* number to theirs (never overnight).
- Notices you send yourself (📣 Message customers).
Nothing else. It never messages a customer's own buyers on your behalf except what that customer set up (posts, assistant replies, order updates, broadcasts to people who subscribed).

## What to show customers (new in v0.6.0)
- **Your logo on every photo:** `.menu` → Settings → 🖼️ Logo watermark → send your logo as a photo. It goes on the bottom-right corner of every photo you post (not videos). Switch it off or remove it on the same screen.
- **The same photo from two vendors:** if another vendor posts a picture that looks the same as an item already in their list, the new item is marked ⚠️ and never auto-approved. They check it and either approve it or ignore it. If the SAME vendor posts the same picture again (even re-uploaded), it updates the old item instead of making a copy.

## What to show customers (new in Stage 8)
- **Trusted vendors:** `.menu` → Vendor groups → the vendor → 🤖 Auto-approve. New items with a sure price are queued without asking, still at the slow pace; anything unsure waits for them. Settings → 🤖 Auto-approve limit caps how many may wait.
- **Post at a good time:** on any item, or on Approve all, "🕒 Approve for a set hour" (for example 18 for 6pm). It only delays the start; limits and quiet hours still apply.
- **Their own words on every post:** Settings → Caption header / footer, e.g. `🔥 NEW ARRIVAL` and `Order: {contact}`. `{price}`, `{brand}` and `{contact}` are filled in; the vendor's name can never be used.
- **Orders with several items:** after the summary a customer can reply *add* or name another item (up to 5 items).
- **Vendors who use Status or direct messages** (only if their customer wants it; try it with one vendor first): Settings → 📲 Status & DM vendors → ON, then Vendor groups → 📲 Add a vendor by number. That vendor's direct messages are not answered by the assistant, so tell the customer to keep personal chats with that vendor off the number, or not to use this for them.
