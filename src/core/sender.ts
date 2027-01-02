import { config } from '../config.js';
import { watermarkImage } from './imageTools.js';
import type { MediaDescriptor } from '../lib/mediaInfo.js';
import { downloadMedia, PostError, throughMediaGate } from './mediaDownload.js';
import type { TenantContext } from './tenantContext.js';

export { PostError, downloadMedia, throughMediaGate };

export interface PostPayload {
  media: MediaDescriptor[];
  /** Saved photo bytes from the database, by media position (null/absent = download from WhatsApp). */
  stored?: Array<Buffer | null>;
  caption: string;
  /** The reseller's logo: when present, every PHOTO gets it stamped on (bottom-right) before sending. Videos are untouched. */
  watermark?: { logo: Buffer };
}

export interface Sender {
  /** Send an item to a group. Returns the WhatsApp message ids. */
  sendGroup(ctx: TenantContext, jid: string, payload: PostPayload): Promise<string[]>;
  /** Post an item to the reseller's status (first photo/video only). */
  sendStatus(ctx: TenantContext, audience: string[], payload: PostPayload): Promise<string[]>;
}

export interface SenderDeps {
  /** Fetch a media file's bytes. Default: download from WhatsApp using the stored descriptor. */
  download?: (d: MediaDescriptor) => Promise<Buffer>;
  sleep?: (ms: number) => Promise<void>;
  rand?: () => number;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Turn a Baileys / network error into a PostError. */
export function classifySendError(err: unknown): PostError {
  if (err instanceof PostError) return err;
  const e = err as { message?: string; output?: { statusCode?: number }; data?: number };
  const msg = e?.message ?? String(err);
  const code = e?.output?.statusCode ?? e?.data;
  if (code === 429 || /rate-overlimit|too many|429/i.test(msg)) return new PostError(`WhatsApp rate limit: ${msg}`, 'ratelimit');
  if (code === 403 || /forbidden|not-authorized|not a participant|403/i.test(msg)) return new PostError(`not allowed to post there: ${msg}`, 'permanent');
  return new PostError(msg, 'transient');
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function makeSender(deps: SenderDeps = {}): Sender {
  const download = deps.download ?? downloadMedia;
  const sleep = deps.sleep ?? realSleep;
  const rand = deps.rand ?? Math.random;

  const content = (d: MediaDescriptor, bytes: Buffer, mimetype: string, caption: string | undefined) =>
    d.type === 'video' ? { video: bytes, mimetype, caption } : { image: bytes, mimetype, caption };

  /** Bytes and mimetype to send for one media item: saved copy first, else WhatsApp; photos get the logo (when set); anything that fails to decode is sent as-is. */
  const prepare = async (d: MediaDescriptor, logo: Buffer | undefined, stored?: Buffer | null): Promise<{ bytes: Buffer; mimetype: string }> => {
    const bytes = stored ?? await download(d);
    if (!logo || d.type !== 'image') return { bytes, mimetype: d.mimetype };
    try {
      const out = await watermarkImage(bytes, logo);
      return { bytes: out.data, mimetype: out.mimetype };
    } catch {
      return { bytes, mimetype: d.mimetype }; // a photo I cannot decode still goes out, without the logo
    }
  };

  return {
    sendGroup: (ctx, jid, payload) =>
      throughMediaGate(async () => {
        const sock = ctx.getSock();
        const ids: string[] = [];
        try {
          if (payload.media.length === 0) {
            const sent = await sock.sendMessage(jid, { text: payload.caption });
            return sent?.key?.id ? [sent.key.id] : [];
          }
          const media = payload.media.slice(0, config.maxMediaPerPost);
          for (let i = 0; i < media.length; i++) {
            if (i > 0) await sleep(2_000 + Math.round(rand() * 2_500)); // a person doesn't fire photos at the same instant
            const m = await prepare(media[i], payload.watermark?.logo, payload.stored?.[i]);
            const sent = await sock.sendMessage(jid, content(media[i], m.bytes, m.mimetype, i === 0 ? payload.caption || undefined : undefined));
            if (sent?.key?.id) ids.push(sent.key.id);
          }
          return ids;
        } catch (err) {
          const e = classifySendError(err);
          // Part of the item may already be out; keep the ids so the product can still be matched to replies.
          (e as PostError & { partialIds?: string[] }).partialIds = ids;
          throw e;
        }
      }),

    sendStatus: (ctx, audience, payload) =>
      throughMediaGate(async () => {
        if (audience.length === 0) throw new PostError('no one to show your status to yet', 'permanent');
        const sock = ctx.getSock();
        try {
          const first = payload.media[0];
          const message = first
            ? await (async () => { const m = await prepare(first, payload.watermark?.logo, payload.stored?.[0]); return content(first, m.bytes, m.mimetype, cut(payload.caption, 600) || undefined); })()
            : { text: cut(payload.caption, 600), backgroundColor: '#128C7E', font: 1 };
          const sent = await sock.sendMessage('status@broadcast', message, { statusJidList: audience });
          return sent?.key?.id ? [sent.key.id] : [];
        } catch (err) {
          throw classifySendError(err);
        }
      }),
  };
}
