import { MediaType } from "../editplan/types";

// ─────────────────────────────────────────────────────────────────────────────
// The Timeline is the Ingest service's output and the Story Intelligence phase's
// input (design spec §2/§3). It is the normalized, time-ordered view of a chat
// archive: clean media (junk dropped by the quality gate) + messages, with the
// reaction→photo *proximity* mapping resolved. It knows nothing about video editing.
//
// Pipeline:  .zip ──[Ingest]──▶ Timeline ──[StoryBrief gen]──▶ StoryBrief ──▶ EditPlan
// ─────────────────────────────────────────────────────────────────────────────

// Why a piece of media was dropped by the quality gate (kept for explainability + the
// Advanced selection UI, which greys these out rather than hiding them).
export type DropReason = "blurry" | "duplicate" | "screenshot" | "dark" | "shaky" | "too_long" | "video";

// Where a media item came from. "whatsapp" = inside the chat export (EXIF usually
// STRIPPED by WhatsApp → placed by message time). "upload" = added separately by the
// user from the camera roll (the critical hero shots that were never sent to the
// group; these KEEP their EXIF, so they place more accurately — see design §3).
export type MediaSource = "whatsapp" | "upload";

// How the item's timestamp was determined, best → worst. "unknown" items are
// "unplaced": surfaced in the Advanced grid for a one-tap manual drag (never guessed).
export type Placement = "exif" | "filename" | "mtime" | "message" | "manual" | "unknown";

export interface MediaItem {
  id: string;                 // stable internal id, e.g. "m23"
  file: string;               // filename inside the archive, e.g. "IMG-20260603-WA0007.jpg"
  type: MediaType;            // image | video | audio (voice note)
  source: MediaSource;        // whatsapp export vs. user-added upload
  // Best-effort capture time (EXIF → filename → mtime → message time), ISO 8601.
  timestamp?: string;
  placement: Placement;       // provenance/confidence of `timestamp`
  sender?: string;            // who shared it (from the attaching message)
  durationSec?: number;       // video / audio length
  width?: number;
  height?: number;
  // Quality-gate verdict. `included: false` ⇒ dropped (with `dropReason`), but kept
  // in the Timeline so the Advanced UI can show it greyed-out.
  included: boolean;
  dropReason?: DropReason;
  phash?: string;             // perceptual signature — burst-duplicate detection (see ingest.ts)
  // For audio (voice note) / video: did audio analysis judge the sound worth featuring
  // as nat-sound (clear singing / speech / laughter)?
  voiceWorthSounding?: boolean;
}

// How a message was paired to a photo (mirrors StoryBrief CaptionMatch). The export
// has no true reply threading, so the default is time-"proximity" (see design §3).
export type ReplyMatch = "proximity" | "sender" | "reply" | "manual";

export interface Message {
  id: string;
  timestamp: string;          // ISO 8601
  sender: string;
  text: string;
  // If this message attached media, the media id; else it's a standalone text message.
  attachesMediaId?: string;
  // If this message is (heuristically) a reply to a photo, that photo's media id + how
  // we decided. This is the reaction→photo mapping made honest.
  repliesToMediaId?: string;
  replyMatch?: ReplyMatch;
  // Marker text the export sometimes leaks (e.g. forwarded boilerplate); lossy.
  forwarded?: boolean;
}

export interface Timeline {
  source: "whatsapp";
  // Group/chat display name parsed from the export.
  chatName?: string;
  media: MediaItem[];         // time-ordered; includes dropped items (included:false)
  messages: Message[];        // time-ordered
  // Detected media locale/timezone offset minutes, if any (export timestamps vary).
  tzOffsetMinutes?: number;
}

// Convenience: only the media that survived the quality gate, in time order.
export function includedMedia(t: Timeline): MediaItem[] {
  return t.media.filter((m) => m.included);
}

// Items we couldn't time-place (placement "unknown" or no timestamp) — the Advanced
// UI shows these as an "unplaced" tray for one-tap manual positioning.
export function unplacedMedia(t: Timeline): MediaItem[] {
  return t.media.filter((m) => !m.timestamp || m.placement === "unknown");
}

// Merge user-added camera-roll photos into an existing Timeline, re-sorted by
// timestamp so each lands in the right place in the story. Added photos are the
// critical hero shots never sent to the group; they keep their EXIF so they usually
// place better than the chat media. Items with no timestamp keep their order at the
// end (the "unplaced" tray). Pure + deterministic.
export function mergeAddedMedia(base: Timeline, added: MediaItem[]): Timeline {
  const media = [...base.media, ...added];
  const placed = media.filter((m) => m.timestamp).sort((a, b) => a.timestamp!.localeCompare(b.timestamp!));
  const unplaced = media.filter((m) => !m.timestamp);
  return { ...base, media: [...placed, ...unplaced] };
}
