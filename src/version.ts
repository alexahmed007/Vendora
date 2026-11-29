import { readFileSync } from 'node:fs';

let version = '0.0.0';
try {
  // dist/version.js sits next to package.json's folder: <app>/dist/version.js -> <app>/package.json
  version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? version;
} catch {
  // running from an unusual layout: keep the default
}

export const VERSION: string = version;
/** Short commit id when the host provides one (Koyeb: KOYEB_GIT_SHA), else ''. */
export const BUILD: string = (process.env.KOYEB_GIT_SHA || process.env.GIT_SHA || process.env.SOURCE_COMMIT || '').slice(0, 7);
