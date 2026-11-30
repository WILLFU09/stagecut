import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';

export interface ImageFingerprint {
  sha256: string;
  /** 64-bit horizontal gradient difference hash (9x8 grayscale grid). */
  dhash: bigint | null;
  /** Downsampled 9x8 RGB24 pixels (216 bytes) for mean-absolute-difference verification. */
  rgb: Uint8Array | null;
}

const FINGERPRINT_WIDTH = 9;
const FINGERPRINT_HEIGHT = 8;
const EXPECTED_RGB_BYTES = FINGERPRINT_WIDTH * FINGERPRINT_HEIGHT * 3;
const MAX_FILE_CACHE_ENTRIES = 512;

const fileFingerprintCache = new Map<string, ImageFingerprint>();

function computeSha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function buildDhashFromRgb24(rgb: Uint8Array): bigint {
  const luma = new Uint8Array(FINGERPRINT_WIDTH * FINGERPRINT_HEIGHT);
  for (let i = 0; i < FINGERPRINT_WIDTH * FINGERPRINT_HEIGHT; i += 1) {
    const r = rgb[i * 3] ?? 0;
    const g = rgb[i * 3 + 1] ?? 0;
    const b = rgb[i * 3 + 2] ?? 0;
    luma[i] = Math.round(r * 0.299 + g * 0.587 + b * 0.114);
  }

  let bits = 0n;
  let bitIdx = 0n;
  for (let y = 0; y < FINGERPRINT_HEIGHT; y += 1) {
    for (let x = 0; x < FINGERPRINT_WIDTH - 1; x += 1) {
      const left = luma[y * FINGERPRINT_WIDTH + x] ?? 0;
      const right = luma[y * FINGERPRINT_WIDTH + x + 1] ?? 0;
      if (left > right) {
        bits |= 1n << bitIdx;
      }
      bitIdx += 1n;
    }
  }
  return bits;
}

function decodeRgb24ViaFfmpeg(
  input: { kind: 'file'; absPath: string } | { kind: 'buffer'; buffer: Buffer },
  timeoutMs = 4000,
): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    const args = [
      '-v',
      'error',
      '-i',
      input.kind === 'file' ? input.absPath : 'pipe:0',
      '-frames:v',
      '1',
      '-vf',
      `scale=${FINGERPRINT_WIDTH}:${FINGERPRINT_HEIGHT}:flags=area`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1',
    ];

    let settled = false;
    const finish = (val: Uint8Array | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };

    let proc: ReturnType<typeof spawn>;
    try {
      proc = spawn('ffmpeg', args, {
        stdio: [input.kind === 'buffer' ? 'pipe' : 'ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch {
      resolve(null);
      return;
    }

    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore kill error
      }
      finish(null);
    }, timeoutMs);
    timer.unref?.();

    proc.stdout?.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });

    proc.on('error', () => {
      finish(null);
    });

    proc.on('close', (code) => {
      if (code !== 0) {
        finish(null);
        return;
      }
      const out = Buffer.concat(chunks);
      if (out.length < EXPECTED_RGB_BYTES) {
        finish(null);
        return;
      }
      finish(new Uint8Array(out.subarray(0, EXPECTED_RGB_BYTES)));
    });

    if (input.kind === 'buffer' && proc.stdin) {
      proc.stdin.on('error', () => {
        // ignore EPIPE if ffmpeg closes early
      });
      proc.stdin.end(input.buffer);
    }
  });
}

export async function computeImageFingerprintFromBuffer(
  buffer: Buffer,
): Promise<ImageFingerprint> {
  const sha256 = computeSha256(buffer);
  const rgb = await decodeRgb24ViaFfmpeg({ kind: 'buffer', buffer });
  return {
    sha256,
    dhash: rgb ? buildDhashFromRgb24(rgb) : null,
    rgb,
  };
}

export async function computeImageFingerprintFromFile(
  absPath: string,
): Promise<ImageFingerprint | null> {
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(absPath);
    if (!stat.isFile() || stat.size === 0) return null;
  } catch {
    return null;
  }

  const cacheKey = `${absPath}|${stat.mtimeMs}|${stat.size}`;
  const cached = fileFingerprintCache.get(cacheKey);
  if (cached) return cached;

  let buffer: Buffer;
  try {
    buffer = await fs.readFile(absPath);
  } catch {
    return null;
  }

  const sha256 = computeSha256(buffer);
  const rgb = await decodeRgb24ViaFfmpeg({ kind: 'file', absPath });
  const fp: ImageFingerprint = {
    sha256,
    dhash: rgb ? buildDhashFromRgb24(rgb) : null,
    rgb,
  };

  if (fileFingerprintCache.size >= MAX_FILE_CACHE_ENTRIES) {
    const oldestKey = fileFingerprintCache.keys().next().value;
    if (oldestKey) {
      fileFingerprintCache.delete(oldestKey);
    }
  }
  fileFingerprintCache.set(cacheKey, fp);
  return fp;
}

export function hammingDistance64(a: bigint, b: bigint): number {
  let diff = a ^ b;
  let count = 0;
  while (diff !== 0n) {
    count += Number(diff & 1n);
    diff >>= 1n;
  }
  return count;
}

export function meanAbsRgbDiff(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 255;
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  }
  return sum / len;
}

/**
 * Returns true when two images are either byte-identical or perceptually identical
 * (e.g. a local reference master re-encoded/resized by Google Flow CDN).
 */
export function areImagesVisuallyDuplicate(
  a: ImageFingerprint,
  b: ImageFingerprint,
  maxHamming = 6,
  maxRgbMad = 8.5,
): boolean {
  if (a.sha256 === b.sha256) return true;
  if (a.dhash !== null && b.dhash !== null && a.rgb && b.rgb) {
    const ham = hammingDistance64(a.dhash, b.dhash);
    if (ham <= maxHamming) {
      const mad = meanAbsRgbDiff(a.rgb, b.rgb);
      if (mad <= maxRgbMad) {
        return true;
      }
    }
  }
  return false;
}

export async function filterDuplicateOrReferenceImages<
  T extends { dataBase64: string; mimeType: string },
>(params: {
  incoming: T[];
  excludeAbsPaths: string[];
}): Promise<{
  kept: T[];
  skippedReferenceCount: number;
  skippedBatchDupCount: number;
}> {
  const uniquePaths = Array.from(new Set(params.excludeAbsPaths.filter(Boolean)));
  const excludedFps: ImageFingerprint[] = [];

  // Process file fingerprints in bounded batches of 6 to avoid spawning too many ffmpeg processes at once
  for (let i = 0; i < uniquePaths.length; i += 6) {
    const slice = uniquePaths.slice(i, i + 6);
    const batch = await Promise.all(slice.map((p) => computeImageFingerprintFromFile(p)));
    for (const fp of batch) {
      if (fp) excludedFps.push(fp);
    }
  }

  const kept: T[] = [];
  const acceptedFps: ImageFingerprint[] = [];
  let skippedReferenceCount = 0;
  let skippedBatchDupCount = 0;

  for (const item of params.incoming) {
    const rawBase64 = item.dataBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
    if (!rawBase64 || rawBase64.length <= 32) continue;
    const buf = Buffer.from(rawBase64, 'base64');
    if (buf.length < 32) continue;

    const fp = await computeImageFingerprintFromBuffer(buf);

    if (excludedFps.some((ex) => areImagesVisuallyDuplicate(fp, ex))) {
      skippedReferenceCount += 1;
      continue;
    }
    if (acceptedFps.some((acc) => areImagesVisuallyDuplicate(fp, acc))) {
      skippedBatchDupCount += 1;
      continue;
    }

    acceptedFps.push(fp);
    kept.push(item);
  }

  return {
    kept,
    skippedReferenceCount,
    skippedBatchDupCount,
  };
}
