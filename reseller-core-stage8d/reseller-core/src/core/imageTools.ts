import sharp from 'sharp';

/**
 * Image work with sharp (a native module: libvips). Used for two things only:
 *  · a perceptual fingerprint ("does this photo look like one we already have?"), and
 *  · putting the reseller's logo on a photo at posting time.
 * Decoding is the memory-heavy part on a small host, so callers run it behind throughMediaGate (one image at a time).
 */

/** Largest image we are willing to decode (pixel count). Protects the 512MB host from a decompression bomb. */
const MAX_PIXELS = 40_000_000;

/**
 * A 64-bit difference hash as 16 hex chars. The picture is shrunk to 9×8 grey pixels and each pixel is compared
 * with its right-hand neighbour, so the same photo re-compressed, resized or sent by another vendor gives the same
 * or a very close hash, while a different photo gives a distant one.
 */
export async function dhash(bytes: Buffer): Promise<string> {
  const raw = await sharp(bytes, { failOn: 'none', limitInputPixels: MAX_PIXELS })
    .greyscale()
    .resize(9, 8, { fit: 'fill' })
    .raw()
    .toBuffer();
  if (raw.length < 72) throw new Error('image could not be decoded');
  let hex = '';
  for (let row = 0; row < 8; row++) {
    let bits = 0;
    for (let col = 0; col < 8; col++) {
      const left = raw[row * 9 + col];
      const right = raw[row * 9 + col + 1];
      bits = (bits << 1) | (left > right ? 1 : 0);
    }
    hex += bits.toString(16).padStart(2, '0');
  }
  return hex;
}

export const MAX_LOGO_BYTES = 5 * 1024 * 1024;

/** Read any image as a logo and normalise it: kept as PNG (transparency kept), fitted inside 512×512, never enlarged. */
export async function prepareLogo(bytes: Buffer): Promise<{ bytes: Buffer; width: number; height: number }> {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new Error('the file is empty');
  if (bytes.length > MAX_LOGO_BYTES) throw new Error('the logo image is too large (max 5MB)');
  const meta = await sharp(bytes, { failOn: 'none', limitInputPixels: MAX_PIXELS }).metadata().catch(() => null);
  if (!meta?.width || !meta?.height) throw new Error('that is not an image I can read');
  const { data, info } = await sharp(bytes, { failOn: 'none', limitInputPixels: MAX_PIXELS })
    .rotate() // respect the phone's EXIF orientation
    .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer({ resolveWithObject: true });
  return { bytes: data, width: info.width, height: info.height };
}

/**
 * Put the logo on a photo: bottom-right corner, 22% of the photo's width (at least 36px, at most 300px), with a
 * small margin. The photo keeps its format (JPEG quality 88, PNG, WebP). Throws when the photo cannot be decoded:
 * the caller (sender) then posts the original bytes, so a bad image never blocks a post.
 */
export async function watermarkImage(bytes: Buffer, logo: Buffer): Promise<{ data: Buffer; mimetype: string }> {
  const meta = await sharp(bytes, { failOn: 'none', limitInputPixels: MAX_PIXELS }).metadata();
  if (!meta.width || !meta.height) throw new Error('image has no size');
  const logoMeta = await sharp(logo, { failOn: 'none', limitInputPixels: MAX_PIXELS }).metadata();
  if (!logoMeta.width || !logoMeta.height) throw new Error('logo has no size');

  const targetW = Math.max(36, Math.min(300, Math.round(meta.width * 0.22)));
  const logoH = Math.max(1, Math.round(targetW * (logoMeta.height / logoMeta.width)));
  const margin = Math.max(8, Math.round(Math.min(meta.width, meta.height) * 0.03));
  const left = Math.max(0, meta.width - targetW - margin);
  const top = Math.max(0, meta.height - logoH - margin);
  const logoBuf = await sharp(logo, { failOn: 'none', limitInputPixels: MAX_PIXELS }).resize(targetW, logoH, { fit: 'fill' }).png().toBuffer();

  // .rotate() applies the EXIF orientation, so the overwritten pixels are where the viewer really sees the corner.
  let img = sharp(bytes, { failOn: 'none', limitInputPixels: MAX_PIXELS }).rotate().composite([{ input: logoBuf, left, top, blend: 'over' }]);
  const format = meta.format;
  if (format === 'png') img = img.png();
  else if (format === 'webp') img = img.webp({ quality: 88 });
  else img = img.jpeg({ quality: 88, mozjpeg: false });
  const data = await img.toBuffer();
  return { data, mimetype: format === 'png' ? 'image/png' : format === 'webp' ? 'image/webp' : 'image/jpeg' };
}
