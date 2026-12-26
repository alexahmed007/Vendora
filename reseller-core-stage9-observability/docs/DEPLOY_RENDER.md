# Deploying to Render (with MongoDB Atlas)

Screens on Render and Atlas change over time; the names below are what to look for. The database step is the same as in
[DEPLOY.md](DEPLOY.md) (section 1): **do that first.** The database holds every customer's WhatsApp login; if it is lost, every customer has to re-link.

## 0. Check it locally first
    cp .env.example .env     # fill in ADMIN_NUMBER and MONGO_URL
    npm ci && npm run build
    NODE_ENV=production npm run doctor
Fix every ❌ before deploying.

## 1. Pick the right kind of instance
**Use a paid instance for real customers.** Render spins a *Free* web service down after 15 minutes without inbound traffic and wakes it on the next request; paid instances never spin down. A sleeping bot is an offline bot: nobody's posts go out and nobody gets answered. Free is fine for a trial of the deploy itself, not for customers. Whichever you choose, it needs enough memory for the sessions you run: see section 6.

## 2. Create the Web Service
1. Push the repo to GitHub (`.gitignore` keeps `.env` and `node_modules` out; commit `package-lock.json` and `.node-version`).
2. Render → New → Web Service → connect the repo.
3. Settings:

| Setting | Value |
|---|---|
| Runtime | Node (the repo pins Node 22 in `.node-version`; without it Render may pick a newer, untested Node) |
| Build command | `npm ci && npm run build` (always `npm ci`, not `npm install`; always include the install step) |
| Start command | `npm start` |
| Health check path | `/health` (Render treats a 2xx/3xx reply within 5 seconds as healthy) |
| Instances | **exactly 1.** Two processes sharing one WhatsApp login throw each other out |

4. Environment variables:

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `ADMIN_NUMBER` | your own number, country code first, digits only (e.g. `2348012345678`) |
| `MONGO_URL` | the Atlas connection string (URL-encode symbols in the password) |
| `TIMEZONE` | `Africa/Lagos` (or yours): it also decides quiet hours for reminders |
| `MAX_SESSIONS` | start with `2` until you have measured memory |
| `GROQ_API_KEY` and/or `GEMINI_API_KEY` | for the assistant (optional at first) |
| `PLATFORM_NAME`, `RENEWAL_INFO` | what customers see in renewal reminders, and how they pay you (see `.env.example`) |

Everything else has a default. Local files are wiped on every Render deploy, so a database is mandatory: if `MONGO_URL` is set but unreachable the bot stops on purpose instead of quietly using local files.

## 3. First start
1. Logs should show `[boot] reseller-bot v… · storage: mongo`, then `[bootstrap] created the control tenant…`, then `[pairing] control: XXXX-XXXX`.
2. On your phone: WhatsApp → Linked devices → Link a device → **Link with phone number instead** → enter the code.
3. In your own chat ("Message yourself") type `.ping`, then `.admin`. A `🟢 Bot online` note arrives after every deploy.
4. `[fatal] storage unavailable` means the database URL or network access is wrong. Fix it; the service restarts until you do.

## 4. Updating
Push to GitHub (or Manual Deploy). Render starts the new instance and only moves traffic to it once its health check passes (it cancels the deploy if that takes longer than 15 minutes). The old and new instance therefore overlap for a moment, and WhatsApp allows one connection per login: the old instance logs `session taken over by another running instance` and lets go. **That is expected.** Allow a minute or two before judging.
- Prefer deploying when it is quiet for your customers (not on the evening of a big sale).
- After changing dependencies or the Node version, use *Manual Deploy → Clear build cache & deploy* once.
- Baileys is pinned to an exact version in `package.json`. Upgrade it deliberately: change the pin, `npm install`, run `npm test`, commit the new lockfile, and watch one customer after the deploy.

## 5. Check it is healthy
- `https://YOUR-APP.onrender.com/health` shows the version, storage, `rssMb` and each session's state. It exposes no phone numbers.
- In your own chat: `.admin` → Customers, 💰 Billing, 📈 Activity.
- You are messaged automatically about: a customer that cannot reconnect, a rate-limited number, high memory, a stopped customer, and renewal reminders sent (see [RUNBOOK.md](RUNBOOK.md)).

## 6. Memory
The numbers in the code are estimates until you measure.
- Look at `rssMb` in `/health` with all customers connected and idle, and again while posting or answering.
- If it stays above about 400 on a 512MB instance, lower `MAX_SESSIONS` or move to a bigger instance. At `MEM_SOFT_MB` the bot stops starting new sessions (you are told); at `MEM_HARD_MB` it tells you, shuts down cleanly and Render restarts it.

## 7. Troubleshooting
| You see | Likely cause | Do |
|---|---|---|
| Deploy "failed" / cancelled | the health check never passed (crash on boot, bad `MONGO_URL`) | read the deploy logs; fix; redeploy |
| `[fatal] storage unavailable` | database URL wrong, or Atlas blocks Render | check the URL and Atlas Network Access |
| Customers all offline after a while on a Free instance | the instance spun down | move to a paid instance |
| `session taken over by another running instance` right after a deploy | normal overlap | wait a minute or two |
| It keeps happening with no deploy | a second copy is running (your laptop, a second Render instance) | stop the other copy; keep Instances at 1 |
| A customer shows `needs_relink` | they unlinked the device on their phone | `.admin` → the customer → Start / resume sends a fresh pairing code |
