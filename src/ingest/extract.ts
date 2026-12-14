import { readdirSync, statSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import exifr from "exifr";
import sharp from "sharp";
import { RawMedia } from "./ingest";
import { mediaTypeForFile } from "./media";
import { VoiceClassifier } from "./voice";

// The Ingest extraction ADAPTER (design §2): the byte-level half that turns real files into
// the RawMedia signals the deterministic pipeline consumes — EXIF capture time, a content
// hash for dedup, image blur/darkness (sharp), and video/audio duration + loudness →
// "voice worth sounding" (ffprobe/ffmpeg). Every signal is best-effort: if a lib or binary
// can't read a file, that signal is just omitted and ingest degrades gracefully.

const exec = promisify(execFile);

// ── pure helpers (unit-tested) ──────────────────────────────────────────────────

// EXIF DateTimeOriginal → naive ISO (no tz) using the value's wall-clock components.
// Placement is relative to the trip, so we keep the local wall time rather than shifting.
export function exifToIso(d: Date | string | number | undefined | null): string | undefined {
  if (d == null) return undefined;
  const date = d instanceof Date ? d : new Date(d);
  if (isNaN(date.getTime())) return undefined;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T` +
    `${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

// Laplacian-variance blur metric → 0..1 (higher = sharper). Blurry images have little
// high-frequency energy, so a low variance. Normalised by a fixed scale.
const LAP_SCALE = 600;
export function blurScoreFromVariance(variance: number): number {
  return Math.max(0, Math.min(1, variance / LAP_SCALE));
}

// Capture date from an ORIGINAL camera filename (IMG_20260605_143022, PXL_20260605…,
// VID_20260605…, 20260605_143022). This is the true capture time — crucial for photos a
// friend sends AFTER the trip (their message timestamp is post-trip, but the file is from
// the trip). WhatsApp's own "IMG-YYYYMMDD-WAxxxx" name is the SEND date (unreliable for
// late shares), so we explicitly skip it and rely on EXIF for those.
export function captureDateFromFilename(file: string): string | undefined {
  if (/-WA\d/i.test(file)) return undefined; // WhatsApp send-date filename, not capture time
  const m = file.match(/(20\d{2})[-_]?(0[1-9]|1[0-2])[-_]?(0[1-9]|[12]\d|3[01])(?:[-_T]?([01]\d|2[0-3])[-_]?([0-5]\d)[-_]?([0-5]\d))?/);
  if (!m) return undefined;
  const [, y, mo, d, hh = "12", mm = "00", ss = "00"] = m;
  return `${y}-${mo}-${d}T${hh}:${mm}:${ss}`;
}

// "Worth sounding" = sustained, audible audio of a sane length (the birthday song, a toast,
// a voice note) — not a near-silent clip or an hour-long file. meanDb is dBFS (≤ 0).
export function voiceWorthFromLoudness(meanDb: number | undefined, durationSec: number | undefined): boolean {
  if (meanDb == null || durationSec == null) return false;
  return meanDb > -32 && durationSec >= 2 && durationSec <= 180;
}

// ── native probes (best-effort; throw → caller degrades) ─────────────────────────

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

async function readExif(path: string): Promise<Date | undefined> {
  const ex = await exifr.parse(path, ["DateTimeOriginal", "CreateDate"]).catch(() => null);
  return ex?.DateTimeOriginal ?? ex?.CreateDate;
}

async function imageStats(path: string): Promise<{ width?: number; height?: number; darkScore: number; blurScore: number; phash?: string; screenLike?: boolean } | null> {
  try {
    const meta = await sharp(path, { failOn: "none" }).metadata();   // header read, no decode
    // ONE decode, shrunk DURING decode (libjpeg DCT scaling), reused for both scores. Both are
    // downscale-invariant: darkScore is a mean luminance, and the blur Laplacian was already being
    // measured at 256px — the old code decoded at full res only to throw the pixels away.
    const { data, info } = await sharp(path, { failOn: "none" })
      .resize(512, 512, { fit: "inside", withoutEnlargement: true })
      .greyscale().raw().toBuffer({ resolveWithObject: true });
    let sum = 0;
    for (const v of data) sum += v;
    const darkScore = (sum / (data.length || 1)) / 255;
    // Laplacian convolution → variance of the response (on the already-decoded buffer).
    const lap = await sharp(data, { raw: { width: info.width, height: info.height, channels: 1 } })
      .resize(256, 256, { fit: "inside" })
      .convolve({ width: 3, height: 3, kernel: [0, 1, 0, 1, -4, 1, 0, 1, 0] })
      .raw().toBuffer();
    let mean = 0;
    for (const v of lap) mean += v;
    mean /= lap.length || 1;
    let varAcc = 0;
    for (const v of lap) varAcc += (v - mean) * (v - mean);
    const variance = varAcc / (lap.length || 1);
    // SCREEN/DOCUMENT detector. Booking confirmations, flight itineraries, chat screenshots and
    // menus kept reaching the cut — they draw chat replies, so reaction signals actively favour them.
    // They share one physical trait no holiday photo has: large FLAT WHITE areas with no colour.
    // Measured on a real trip — junk averaged 61% near-white pixels, real photos 0.3% — so a 10%
    // threshold caught 17 of 20 with ZERO false positives across 153 good photos. Free, local, and
    // deterministic; it replaced a Gemini call that cost 5-20s and had to run before the brief.
    const { data: rgb, info: ri } = await sharp(path, { failOn: "none" })
      .resize(128, 128, { fit: "inside" }).raw().toBuffer({ resolveWithObject: true });
    let flatWhite = 0, satSum = 0;
    const px = ri.width * ri.height;
    for (let i = 0; i < px; i++) {
      const R = rgb[i * ri.channels], G = rgb[i * ri.channels + 1], B = rgb[i * ri.channels + 2];
      const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
      satSum += mx ? (mx - mn) / mx : 0;
      if (mx > 235 && mx - mn < 12) flatWhite++;
    }
    const screenLike = flatWhite / px > 0.10 && satSum / px < 0.25;
    // Perceptual hash (dHash) from the buffer we ALREADY decoded — a 9x8 greyscale gradient
    // signature. sha256 only catches byte-identical files, so WhatsApp burst shots (WA0024 /
    // WA0026, seconds apart) sailed through and landed in the reel back-to-back. This catches them.
    const small = await sharp(data, { raw: { width: info.width, height: info.height, channels: 1 } })
      .resize(9, 8, { fit: "fill" }).raw().toBuffer();
    let phash = "";
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) phash += small[y * 9 + x] > small[y * 9 + x + 1] ? "1" : "0";
    // EXIF orientation 5-8 = the pixels are stored rotated 90°: the photo as seen (and as Chrome
    // renders it) has width/height swapped. Report the displayed dimensions — zoomFocus crops by them.
    const swap = (meta.orientation ?? 1) >= 5;
    return { width: swap ? meta.height : meta.width, height: swap ? meta.width : meta.height, darkScore, blurScore: blurScoreFromVariance(variance), phash, screenLike };
  } catch {
    return null;
  }
}

async function probeDuration(path: string): Promise<{ durationSec?: number; width?: number; height?: number }> {
  try {
    const { stdout } = await exec("ffprobe", [
      "-v", "error", "-show_entries", "format=duration",
      "-show_entries", "stream=width,height", "-of", "json", path,
    ]);
    const j = JSON.parse(stdout);
    const vstream = (j.streams ?? []).find((s: { width?: number }) => s.width);
    return { durationSec: j.format?.duration ? +j.format.duration : undefined, width: vstream?.width, height: vstream?.height };
  } catch {
    return {};
  }
}

async function meanLoudnessDb(path: string): Promise<number | undefined> {
  try {
    // ffmpeg writes volumedetect output to stderr and exits 0; capture stderr either way.
    let stderr = "";
    try {
      const r = await exec("ffmpeg", ["-hide_banner", "-nostdin", "-i", path, "-af", "volumedetect", "-f", "null", "-"]);
      stderr = r.stderr;
    } catch (e) {
      stderr = (e as { stderr?: string }).stderr ?? "";
    }
    const m = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
    return m ? parseFloat(m[1]) : undefined;
  } catch {
    return undefined;
  }
}

// ── the extractor ────────────────────────────────────────────────────────────────

export interface ExtractOptions {
  limit?: number;
  concurrency?: number;
  onProgress?: (done: number, total: number) => void;
  // Optional confirm step: loudness is the cheap pre-filter; the classifier (e.g. Gemini)
  // only sees clips that already passed it, so calls stay bounded.
  classifier?: VoiceClassifier;
}

// loudness pre-filter ∧ optional classifier confirm
async function voiceWorth(opts: ExtractOptions, clip: { path: string; mime: string; durationSec?: number; meanDb?: number }): Promise<boolean> {
  if (!voiceWorthFromLoudness(clip.meanDb, clip.durationSec)) return false;
  return opts.classifier ? opts.classifier.classify(clip) : true;
}

async function mapPool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let idx = 0;
  const worker = async () => { while (idx < items.length) { const i = idx++; out[i] = await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  return out;
}

// Produce RawMedia[] for every media file in `dir`, ready to hand to ingest().
export async function extractMedia(dir: string, opts: ExtractOptions = {}): Promise<RawMedia[]> {
  const files = readdirSync(dir).filter((f) => !f.startsWith(".") && mediaTypeForFile(f));
  const list = opts.limit ? files.slice(0, opts.limit) : files;
  let done = 0;
  const out = await mapPool(list, opts.concurrency ?? 6, async (file) => {
    const path = join(dir, file);
    const type = mediaTypeForFile(file)!;
    const rm: RawMedia = {
      file, source: "whatsapp",
      mtime: new Date(statSync(path).mtimeMs).toISOString(),
      hash: sha256(path),
    };
    try {
      if (type === "image") {
        rm.exifTimestamp = exifToIso(await readExif(path));
        const im = await imageStats(path);
        if (im) { rm.width = im.width; rm.height = im.height; rm.phash = im.phash; rm.screenLike = im.screenLike; rm.quality = { blurScore: im.blurScore, darkScore: im.darkScore }; }
      } else if (type === "video") {
        const v = await probeDuration(path);
        rm.width = v.width; rm.height = v.height; rm.durationSec = v.durationSec;
        const meanDb = await meanLoudnessDb(path);
        rm.voiceWorthSounding = await voiceWorth(opts, { path, mime: "video/mp4", durationSec: v.durationSec, meanDb });
        rm.quality = { durationSec: v.durationSec };
      } else if (type === "audio") {
        const v = await probeDuration(path);
        rm.durationSec = v.durationSec;
        const meanDb = await meanLoudnessDb(path);
        rm.voiceWorthSounding = await voiceWorth(opts, { path, mime: "audio/ogg", durationSec: v.durationSec, meanDb });
      }
    } catch {
      // degrade: keep filename/mtime/hash only
    }
    // No EXIF capture time? Fall back to a camera-filename date so late-shared originals land
    // in their real trip moment, not at the post-trip message time.
    rm.exifTimestamp = rm.exifTimestamp ?? captureDateFromFilename(file);
    opts.onProgress?.(++done, list.length);
    return rm;
  });
  return out;
}

// Burst shots — near-identical frames taken seconds apart — are a different FILE each time, so the
// sha256 dedup never saw them and the cut ended up showing the same moment twice in a row. Cluster
// by perceptual-hash distance and keep the SHARPEST frame of each burst; the rest are marked
// `nearDup` and the quality gate drops them as duplicates.
