import { downloadContentFromMessage } from '@whiskeysockets/baileys';
import { config } from '../config.js';
import type { MediaDescriptor } from '../lib/mediaInfo.js';

/** What went wrong, in the terms the publisher needs to decide what to do next. */
export class PostError extends Error {
  constructor(
    message: string,
    /** permanent: don't retry · ratelimit: WhatsApp is pushing back, stop for a while · transient: try again later */
    readonly kind: 'permanent' | 'ratelimit' | 'transient',
  ) {
    super(message);
  }
}

export type MediaDownloader = (d: MediaDescriptor) => Promise<Buffer>;

async function downloadFromWhatsApp(d: MediaDescriptor): Promise<Buffer> {
  const cap = d.type === 'video' ? config.maxVideoBytes : config.maxImageBytes;
  if (d.fileLength > cap) throw new PostError(`media too large (${Math.round(d.fileLength / 1024 / 1024)}MB)`, 'permanent');
  if (!d.mediaKey || !d.directPath) throw new PostError('media details missing', 'permanent');
  try {
    const stream = await downloadContentFromMessage(
      { mediaKey: Buffer.from(d.mediaKey, 'base64'), directPath: d.directPath, url: d.url || undefined },
      d.type,
    );
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of stream) {
      total += chunk.length;
      if (total > cap) throw new PostError('media too large', 'permanent');
      chunks.push(chunk);
    }
    if (total === 0) throw new PostError('media came back empty', 'permanent');
    return Buffer.concat(chunks);
  } catch (err) {
    if (err instanceof PostError) throw err;
    const e = err as { message?: string; output?: { statusCode?: number }; statusCode?: number; data?: number };
    const msg = e.message ?? String(err);
    const code = e.output?.statusCode ?? e.statusCode ?? e.data;
    // WhatsApp keeps media for a limited time and the vendor may delete the post. 403/404/410 (or
    // "Failed to fetch stream", which Baileys throws for them) means the file is gone for good:
    // retrying cannot help, so the job must leave the queue.
    const gone = code === 403 || code === 404 || code === 410 || /Failed to fetch stream|\b(403|404|410)\b|expired|not found|gone|deleted/i.test(msg);
    if (gone) throw new PostError('the photo/video is no longer on WhatsApp (expired or deleted)', 'permanent');
    throw new PostError(`download failed: ${msg}`, 'transient');
  }
}

// Tests replace the download with a stub (there is no WhatsApp in the sandbox). Pass null to restore the real one.
let testDownloader: MediaDownloader | null = null;
export function setMediaDownloader(fn: MediaDownloader | null): void {
  testDownloader = fn;
}

/** Fetch a media file's bytes: from WhatsApp using the stored descriptor (or the test stub). */
export function downloadMedia(d: MediaDescriptor): Promise<Buffer> {
  return (testDownloader ?? downloadFromWhatsApp)(d);
}

/** One download + decode + send at a time across ALL tenants, so memory stays flat on a small host. */
let gate: Promise<unknown> = Promise.resolve();
export function throughMediaGate<T>(work: () => Promise<T>): Promise<T> {
  const run = gate.then(work, work);
  gate = run.catch(() => undefined);
  return run;
}
