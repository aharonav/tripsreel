import { MediaType } from "../editplan/types";
import { Placement, DropReason } from "./timeline";

// Media classification + time-placement + quality gating. Pure helpers — the heavy
// extraction (EXIF/ffprobe/pixel blur) is done by an adapter and passed in as signals,
// so the deterministic decision logic here is fully unit-testable (design §2: the
// pipeline is the moat, and every stage is independently testable).

const EXT_IMAGE = new Set(["jpg", "jpeg", "png", "webp", "heic", "heif", "gif"]);
const EXT_VIDEO = new Set(["mp4", "mov", "3gp", "mkv", "webm"]);
const EXT_AUDIO = new Set(["opus", "m4a", "aac", "mp3", "ogg", "wav"]);

export function extOf(file: string): string {
  const m = file.toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : "";
}

// Classify by extension. Returns null for non-media (pdf, vcf, …) so ingest can skip it.
export function mediaTypeForFile(file: string): MediaType | null {
  const e = extOf(file);
  if (EXT_IMAGE.has(e)) return "image";
  if (EXT_VIDEO.has(e)) return "video";
  if (EXT_AUDIO.has(e)) return "audio";
  return null;
}

// Screenshots are quality-gated out (design §4). WhatsApp/Android/iOS name them
// distinctively; also catch the "WA" pattern only for true screenshots, not normal media.
export function isScreenshot(file: string): boolean {
  return /screenshot|screen shot|screen_shot|\bscr\b/i.test(file);
}

// Extract a capture time from common camera filename patterns when EXIF is absent.
// IMG-20260603-WA0007.jpg (WhatsApp, date only), IMG_20260603_142311.jpg / VID_...,
// PXL_20260603_142311.jpg (Pixel), Screenshot_20260603-1423.png, 20260603_142311.jpg.
// `hasTime` distinguishes a full timestamp from a date-only name (WhatsApp media), which
// matters for placement: a date-only name is LESS precise intra-day than the message time.
export function timestampFromFilename(file: string): { iso: string; hasTime: boolean } | undefined {
  const m = file.match(/(20\d{2})(\d{2})(\d{2})(?:[ _\-T]?(\d{2})(\d{2})(\d{2})?)?/);
  if (!m) return undefined;
  const [, y, mo, d, hh, mi, ss] = m;
  if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return undefined;
  const hasTime = hh != null;
  return { iso: `${y}-${mo}-${d}T${hh ?? "12"}:${mi ?? "00"}:${ss ?? "00"}`, hasTime };
}

export interface PlacementSignals {
  exifTimestamp?: string;   // EXIF DateTimeOriginal (+offset) — best
  filename: string;
  mtime?: string;           // file mtime — weak
  messageTimestamp?: string; // time of the WhatsApp message that attached it
}

// Resolve the best timestamp + its provenance. Priority (design §3 add-photos): EXIF →
// filename pattern → file mtime → attaching-message time → unknown (the "unplaced" tray).
// Note: WhatsApp media usually has NO EXIF (stripped on send) so it lands on "message";
// user-added camera-roll photos keep EXIF so they place on "exif" — more accurately.
export function resolvePlacement(s: PlacementSignals): { timestamp?: string; placement: Placement } {
  if (s.exifTimestamp) return { timestamp: s.exifTimestamp, placement: "exif" };
  const fromName = timestampFromFilename(s.filename);
  // A filename WITH a time beats the message time; a date-only filename does not (the
  // message time is more precise intra-day — WhatsApp media is the date-only case).
  if (fromName?.hasTime) return { timestamp: fromName.iso, placement: "filename" };
  if (s.messageTimestamp) return { timestamp: s.messageTimestamp, placement: "message" };
  if (fromName) return { timestamp: fromName.iso, placement: "filename" };
  if (s.mtime) return { timestamp: s.mtime, placement: "mtime" };
  return { placement: "unknown" };
}

export interface QualitySignals {
  blurScore?: number;  // 0..1, lower = blurrier (from a Laplacian-variance probe)
  darkScore?: number;  // 0..1 mean luma, lower = darker
  shakyScore?: number; // 0..1 video motion instability, higher = shakier
  durationSec?: number;
}

export interface GateConfig {
  blurMin: number;      // drop below this sharpness
  darkMin: number;      // drop below this brightness
  shakyMax: number;     // drop above this shake
  maxVideoSec: number;  // drop clips longer than this (too long for a montage cut)
  skipVideo?: boolean;  // v1: leave videos out entirely (picking the right in-point is unsolved)
}

export const DEFAULT_GATE: GateConfig = { blurMin: 0.15, darkMin: 0.06, shakyMax: 0.85, maxVideoSec: 90 };

// Decide whether one item survives the quality gate. `seenHashes` accumulates content
// hashes for dedup (mutated). Returns the drop reason or undefined (kept). Missing
// signals ⇒ not dropped on that axis (we never drop what we can't measure).
export function gateItem(
  file: string,
  type: MediaType,
  hash: string | undefined,
  q: QualitySignals,
  seenHashes: Set<string>,
  cfg: GateConfig = DEFAULT_GATE,
): DropReason | undefined {
  if (type === "image" && isScreenshot(file)) return "screenshot";
  if (hash) {
    if (seenHashes.has(hash)) return "duplicate";
    seenHashes.add(hash);
  }
  if (q.blurScore != null && q.blurScore < cfg.blurMin) return "blurry";
  if (q.darkScore != null && q.darkScore < cfg.darkMin) return "dark";
  if (type === "video") {
    if (cfg.skipVideo) return "video";   // v1: reels are photo montages; videos are left out
    if (q.shakyScore != null && q.shakyScore > cfg.shakyMax) return "shaky";
    if (q.durationSec != null && q.durationSec > cfg.maxVideoSec) return "too_long";
  }
  return undefined;
}
