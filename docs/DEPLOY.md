# Deploying to Koyeb (with MongoDB Atlas)

Screens on Koyeb and Atlas change over time; the names below are what to look for, not a promise about the exact layout.

## 0. Before anything: run the doctor locally
    cp .env.example .env     # fill in ADMIN_NUMBER and MONGO_URL (step 1)
    npm install && npm run build
    NODE_ENV=production npm run doctor
It connects to your database, writes/reads/deletes a test record, and tells you in plain words what is wrong.
Fix every ❌ before deploying. Re-run it after you change settings.

## 1. The database (MongoDB Atlas free cluster)
The database holds each customer's WhatsApp login. **If it is lost, every customer has to re-link.** Do not use local files in production.
1. Create a free cluster (M0), a database user with a long random password, and a database name such as `resellerbot`.
2. Network Access: Koyeb instances don't have a fixed IP, so allow `0.0.0.0/0` (everywhere). That is only acceptable because the password is strong and the connection is encrypted; never reuse the password.
3. Copy the connection string. It looks like `mongodb+srv://USER:PASSWORD@cluster0.xxxx.mongodb.net/resellerbot?retryWrites=true&w=majority`.
   If the password has symbols (`@ : / ? #`), URL-encode them.
4. Free clusters have limited backup options. Take an occasional export so you can recover customer records.

## 2. The Koyeb service
1. Push this repo to GitHub (the `.gitignore` already keeps `.env` and `node_modules` out).
2. Koyeb → Create service → GitHub → pick the repo → builder **Dockerfile** (it is at the repo root).
3. Instance: a 512MB instance is enough to start with. Make sure the plan you choose **stays running**: a plan that scales to zero or sleeps when idle will take every customer offline.
4. **Instances: exactly 1.** Never scale to 2: two processes sharing a WhatsApp login throw each other out.
5. Port **8000**, health check path **/health** (HTTP).
6. Environment variables:

| Variable | Value |
|---|---|
| `ADMIN_NUMBER` | your own number, country code first, digits only (e.g. `2348012345678`) |
| `MONGO_URL` | the Atlas connection string from step 1 |
| `TIMEZONE` | `Africa/Lagos` (or yours) |
| `MAX_SESSIONS` | `2` on a 512MB instance until you've measured (see below) |
| `GROQ_API_KEY` and/or `GEMINI_API_KEY` | for the AI assistant (optional at first) |

Everything else has a sensible default (see `.env.example`). The image already sets `NODE_ENV=production`, port 8000 and a 350MB heap limit.

## 3. First start
1. Open the service logs. You should see `[boot] reseller-bot v… · storage: mongo`, then `[bootstrap] created the control tenant…`, then `[pairing] control: XXXX-XXXX`.
2. On your phone: WhatsApp → Linked devices → Link a device → **Link with phone number instead** → enter the code.
3. In your own chat ("Message yourself") type `.ping`, then `.admin`. A `🟢 Bot online` message arrives after every deploy.
4. If the logs say `[fatal] storage unavailable`, the database URL or network access is wrong. The service restarts until you fix it; that is deliberate (it will not quietly use local files).

## 4. Updating
Push to GitHub; Koyeb redeploys. For a short moment the new and old instance overlap. WhatsApp lets only one connection use a login, so the old instance logs `session taken over by another running instance` and stops that customer; the new one carries on. This is expected, and the stored customer status is left alone so they start again after the next restart. Allow a minute or two after a deploy before judging.

## 5. Memory
The bot is built for small hosts, but the numbers are estimates until you measure:
- Open `https://YOUR-APP/health`: it shows `rssMb` and each session's state.
- Check it idle with all customers connected, and again while posting or answering.
- If `rssMb` stays above about 400 on a 512MB instance, lower `MAX_SESSIONS` or move to a bigger instance. The bot stops starting new sessions at `MEM_SOFT_MB` and shuts down cleanly at `MEM_HARD_MB` (the host restarts it).

## 6. Housekeeping
- Never commit `.env` or paste keys into chat. If a key ever leaks, rotate it.
- Keep a record of which customers are on which plan: `.admin list`.
- The service is a single process: don't run it on your laptop and on Koyeb with the same database at the same time.

## Render (what to set, and why)
- **Runtime:** Node. The repo pins Node 22 (`.node-version`, `engines` `>=20.19.0 <25`). Without that, Render picks the newest Node that satisfies `engines` (it picked 26 once), which is untested.
- **Build command:** `npm ci && npm run build`. Use `npm ci` (installs exactly what `package-lock.json` says) rather than `npm install`, and always include the install step: a bare `npm run build` compiles against whatever `node_modules` is lying around in Render's cache.
- **Start command:** `npm start`
- **Environment:** `ADMIN_NUMBER`, `MONGO_URL` (and `NODE_ENV=production`), as in step 1–3 above. Local files are lost on every Render deploy, so a database is mandatory.
- **After changing dependencies or the Node version:** use *Manual Deploy → Clear build cache & deploy* once.
- Commit `package-lock.json` (and `.node-version`). Baileys is pinned to an exact version (7.2.0) in `package.json`; upgrade it deliberately, run `npm test`, and commit the new lockfile.
