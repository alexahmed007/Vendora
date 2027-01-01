/**
 * Comparing "does this photo look like that one?" fingerprints (difference hashes, dHash).
 * Pure hex-string logic; the image decoding that produces the hash lives in core/imageTools.
 */

/** How many bits differ between two 64-bit hex hashes (0 = the same picture). Unknown shapes count as completely different. */
export function hammingDistance(a: string, b: string): number {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || !/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return 64;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { d += x & 1; x >>= 1; }
  }
  return d;
}
