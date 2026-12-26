// Pre-flight check: run it before (and after) deploying.   npm run doctor
// Loads the same .env / environment as the bot and tells you, in plain words, what will and won't work.
import './config.js';
import { config } from './config.js';
import { makeAiClient } from './core/ai.js';
import { getAdapter } from './store/pluginStore.js';
import { listTenants } from './store/tenants.js';
import { VERSION } from './version.js';

type Level = 'pass' | 'warn' | 'fail';
const icon = { pass: '✅', warn: '⚠️ ', fail: '❌' } as const;
const state: { worst: Level } = { worst: 'pass' };
const say = (level: Level, text: string) => {
  console.log(`${icon[level]} ${text}`);
  if (level === 'fail' || (level === 'warn' && state.worst === 'pass')) state.worst = level;
};

const production = process.env.NODE_ENV === 'production';
console.log(`reseller-bot v${VERSION} pre-flight check${production ? ' (production)' : ''}\n`);

// Node
const [major, minor] = process.versions.node.split('.').map(Number);
(major > 20 || (major === 20 && minor >= 19)) && major >= 20
  ? say('pass', `Node ${process.version}`)
  : say('fail', `Node ${process.version} is too old: this bot needs Node 20.19 or newer (the Docker image uses 22).`);

// Admin number
if (!config.adminNumber) say('fail', 'ADMIN_NUMBER is not set. Set it to your own WhatsApp number (country code first, digits only): it becomes the admin account.');
else if (config.adminNumber.length < 8 || config.adminNumber.length > 15) say('fail', `ADMIN_NUMBER "${config.adminNumber}" doesn't look like a phone number (8 to 15 digits, country code first).`);
else say('pass', `ADMIN_NUMBER is set (${config.adminNumber})`);

// Time zone
try {
  new Intl.DateTimeFormat('en', { timeZone: config.timeZone });
  say('pass', `Time zone ${config.timeZone}`);
} catch {
  say('fail', `TIMEZONE "${config.timeZone}" is not a valid time zone name (try Africa/Lagos).`);
}

// Storage: connect, write, read, delete
const hasDbUrl = Boolean(process.env.MONGO_URL || process.env.POSTGRES_URL || process.env.MYSQL_URL || process.env.DB_URL);
try {
  const adapter = await getAdapter();
  const table = 'core_doctor';
  await adapter.set(table, 'ping', { at: Date.now() });
  const back = await adapter.get(table, 'ping');
  await adapter.del(table, 'ping');
  if (!back) say('fail', `Storage (${adapter.name}) accepted a write but returned nothing when read back.`);
  else if (adapter.name === 'file') {
    say(production ? 'fail' : 'warn', production
      ? 'Storage is local files. On Koyeb that disappears on every redeploy, so every customer would have to re-link. Set MONGO_URL (or POSTGRES_URL).'
      : 'Storage is local files (fine for testing). For production set MONGO_URL (or POSTGRES_URL): local files disappear on redeploys.');
  } else say('pass', `Storage: ${adapter.name} (write, read and delete all worked)`);
} catch (err) {
  say('fail', `${hasDbUrl ? 'The database you configured' : 'Storage'} could not be used: ${(err as Error).message}`);
}

// Customers
try {
  const tenants = await listTenants();
  const control = tenants.find((t) => t.number === config.adminNumber);
  say('pass', `${tenants.length} customer${tenants.length === 1 ? '' : 's'} in storage${control ? `, your control account is "${control.id}" (${control.status})` : config.adminNumber ? ' (your control account will be created on first start)' : ''}`);
} catch {
  /* storage already reported */
}

// AI
const ai = makeAiClient();
ai.providers > 0
  ? say('pass', `AI customer care: ${ai.providers} provider${ai.providers === 1 ? '' : 's'} configured`)
  : say('warn', 'No AI key set (GROQ_API_KEY / GEMINI_API_KEY / AI_BASE_URL + AI_API_KEY): the assistant cannot answer customers until one is added.');

// Image library (logo watermark and duplicate-photo detection)
try {
  const sharp = (await import('sharp')).default;
  say('pass', `Image tools: sharp ${sharp.versions.sharp} (logo watermark and duplicate-photo detection)`);
} catch (err) {
  say('fail', `The image library (sharp) could not be loaded: ${(err as Error).message}. Run npm ci so the native image packages are installed (the Docker image adds the linux-x64 build).`);
}

// Memory
const heapArg = /max-old-space-size=(\d+)/.exec(`${process.env.NODE_OPTIONS ?? ''} ${process.execArgv.join(' ')}`)?.[1];
// Stage 9 measurement (scripts/profileMemory.mjs): base process ~200MB + ~14MB per unlinked Baileys session; allow ~30MB
// per session for linked, busy sessions and photo spikes. A rough guard only: /health and /metrics show the real numbers.
const estimate = 200 + 30 * config.maxSessions;
if (!heapArg) say('warn', 'No heap limit set. On a 512MB host add NODE_OPTIONS=--max-old-space-size=350 (the Docker image does this).');
else say('pass', `Heap limit ${heapArg}MB`);
estimate > config.memHardMb
  ? say('warn', `MAX_SESSIONS=${config.maxSessions} needs roughly ${estimate}MB but MEM_HARD_MB is ${config.memHardMb}. Lower MAX_SESSIONS (2 is a safe start on 512MB) or use a bigger instance. These numbers are estimates: watch /health and /metrics for real memory use.`)
  : say('pass', `MAX_SESSIONS=${config.maxSessions} (about ${estimate}MB estimated, limit ${config.memHardMb}MB)`);

console.log(state.worst === 'fail' ? '\nNot ready: fix the ❌ items above.' : state.worst === 'warn' ? '\nReady, with warnings.' : '\nAll good.');
process.exit(state.worst === 'fail' ? 1 : 0);
