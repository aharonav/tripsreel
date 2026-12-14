import { MediaType } from "../editplan/types";
import {
  Timeline, MediaItem, Message, MediaSource,
} from "./timeline";
import { parseChat, ParseOptions } from "./parse";
import {
  mediaTypeForFile, resolvePlacement, gateItem, GateConfig, DEFAULT_GATE, QualitySignals,
} from "./media";
import { mapReplies, ReplyConfig, DEFAULT_REPLY } from "./reply";
import { usablePhash } from "../story/trim";

// The Ingest orchestrator: messy WhatsApp `.zip` contents → a clean, normalized
// Timeline (design spec §2, build phase 3). The byte-level extraction (unzip, EXIF,
// ffprobe, pixel blur, content hash) is an ADAPTER that produces RawMedia signals; this
// module is the deterministic pipeline that turns signals → Timeline. That separation
// keeps the moat (the pipeline) unit-testable without real media or native deps.

// One media file discovered in the archive (or added by the user), plus any signals the
// extraction adapter could compute. All signal fields are optional — ingest degrades
// gracefully (never drops what it can't measure; never guesses a time it can't read).
export interface RawMedia {
  file: string;
  source?: MediaSource;     // default "whatsapp"
  exifTimestamp?: string;
  mtime?: string;
  hash?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  voiceWorthSounding?: boolean;
  phash?: string;      // perceptual (dHash) signature — catches burst shots sha256 can't
  screenLike?: boolean; // large flat white areas + no colour → a screenshot, receipt or menu
  nearDup?: boolean;   // a near-identical burst frame; a sharper one of the same moment won
  quality?: QualitySignals;
}

export interface IngestOptions {
  parse?: ParseOptions;
  gate?: GateConfig;
  reply?: ReplyConfig;
  chatName?: string;
  // Filenames the USER explicitly added ("add photos"). They asked for these — no quality gate,
  // no screenshot heuristic, no burst dedup may drop them.
  protectFiles?: Set<string>;
  // "This photo goes after that one" — added file → the file it should follow (see tap-to-place).
  placeAfter?: Map<string, string>;
}

export interface IngestResult {
  timeline: Timeline;
  // Per-media reply counts (the data-driven crowd-favourite signal for StoryBrief).
  replyCounts: Map<string, number>;
}

// Drop burst frames: same scene, seconds apart. Keeps ONE per burst — the sharpest available, or
// the first when blur wasn't measured. Measured on a real 239-photo trip, the pairs a user actually
// complained about sat at perceptual distance 0-3, while the MEDIAN distance between any two photos
// was 8 (holiday photos share gradients: sky up, ground down) — so the distance must be tight AND
// paired with a short time window, or it deletes the trip.
const PHASH_MAX_DISTANCE = 5;
const BURST_WINDOW_SEC = 150;
export function markBurstDuplicates(media: MediaItem[], protect?: Set<string>): void {
  const ham = (a: string, b: string) => { let d = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++; return d; };
  const tOf = (m: MediaItem) => Date.parse(m.timestamp || "") || 0;
  const pool = media.filter((m) => m.included && m.type === "image" && usablePhash(m.phash) && tOf(m));
  pool.sort((a, b) => tOf(a) - tOf(b));
  const dropped = new Set<string>();
  for (let i = 0; i < pool.length; i++) {
    if (dropped.has(pool[i].id)) continue;
    const cluster = [pool[i]];
    for (let j = i + 1; j < pool.length; j++) {
      if ((tOf(pool[j]) - tOf(pool[i])) / 1000 > BURST_WINDOW_SEC) break;   // time-sorted: stop early
      if (dropped.has(pool[j].id)) continue;
      if (ham(pool[i].phash!, pool[j].phash!) <= PHASH_MAX_DISTANCE) cluster.push(pool[j]);
    }
    if (cluster.length < 2) continue;
    for (const m of cluster) if (m !== cluster[0] && !protect?.has(m.file)) { dropped.add(m.id); m.included = false; m.dropReason = "duplicate"; }
  }
  if (dropped.size) console.error(`burst duplicates: ${dropped.size} near-identical frames dropped`);
}

// A short, stable id from the filename (FNV-1a, base36). Collisions are astronomically unlikely
// but resolved deterministically so two files can never share an id.
export function stableId(file: string, taken?: Set<string>): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < file.length; i++) { h ^= file.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  const base = `m${h.toString(36)}`;
  if (!taken?.has(base)) return base;
  for (let n = 1; ; n++) if (!taken.has(`${base}_${n}`)) return `${base}_${n}`;
}

// BETWEEN the shots, not stacked on one.
//
// The first version gave every placed photo `anchor + 1s`, so three photos sent to the same moment
// landed one second apart — a clump, which is the exact thing placement was meant to end. A photo
// belongs IN THE GAP: spread evenly between its anchor and whatever comes next, so it reads as
// part of the sequence rather than an appendix to one shot.
export function placedTimes(
  placeAfter: Map<string, string>, timeOf: Map<string, number>,
): Map<string, string> {
  const out = new Map<string, string>();
  const moving = new Set(placeAfter.keys());
  // Every anchor's followers, in the order they were named.
  const byAnchor = new Map<string, string[]>();
  for (const [file, anchor] of placeAfter) {
    if (!timeOf.has(anchor)) continue;                  // anchor gone — leave the photo alone
    (byAnchor.get(anchor) ?? byAnchor.set(anchor, []).get(anchor)!).push(file);
  }
  // The timeline as it stands, ignoring the photos being moved (they're about to leave their slot).
  const fixed = [...timeOf.entries()].filter(([f]) => !moving.has(f)).map(([, t]) => t).sort((a, b) => a - b);
  for (const [anchor, files] of byAnchor) {
    const at = timeOf.get(anchor)!;
    const next = fixed.find((t) => t > at);
    // No following shot (the anchor is last) → a minute is plenty of room.
    const gap = next != null ? next - at : 60_000;
    files.forEach((f, i) => out.set(f, new Date(at + (gap * (i + 1)) / (files.length + 1)).toISOString()));
  }
  return out;
}

export function ingest(chatText: string, rawMedia: RawMedia[], options: IngestOptions = {}): IngestResult {
  const lines = parseChat(chatText, options.parse);

  // 1. Messages + a filename→attaching-line index (for sender + message-time placement).
  const messages: Message[] = [];
  const attachByFile = new Map<string, { sender: string; timestamp: string }>();
  let n = 0;
  for (const l of lines) {
    if (l.systemLine) continue;
    const id = `msg${n++}`;
    if (l.attachedFile) {
      attachByFile.set(l.attachedFile, { sender: l.sender, timestamp: l.timestamp });
    }
    messages.push({
      id, timestamp: l.timestamp, sender: l.sender, text: l.text,
      // attachesMediaId is filled once media ids are assigned (below).
    });
  }

  // 2. Build media items: classify, place in time, quality-gate (with dedup).
  const seenHashes = new Set<string>();
  const fileToId = new Map<string, string>();
  const media: MediaItem[] = [];
  const usedIds = new Set<string>();
  for (const rm of rawMedia) {
    const type = mediaTypeForFile(rm.file);
    if (!type) continue; // skip non-media (pdf, vcf, …)
    // STABLE IDS. Ids used to be positional (m0, m1, … in directory order), which meant every
    // re-plan could hand the same id to a DIFFERENT photo — the file set changes when photos are
    // added, and the OS's directory order isn't stable either. The user's saved selection then
    // pointed at whatever now occupied that slot ("it is not what I selected"). Deriving the id
    // from the FILENAME makes it permanent for the life of the reel.
    const id = stableId(rm.file, usedIds);
    usedIds.add(id);
    fileToId.set(rm.file, id);

    const attach = attachByFile.get(rm.file);
    const { timestamp, placement } = resolvePlacement({
      exifTimestamp: rm.exifTimestamp,
      filename: rm.file,
      mtime: rm.mtime,
      messageTimestamp: attach?.timestamp,
    });
    const dropReason = options.protectFiles?.has(rm.file) ? undefined
      : (type === "image" && rm.screenLike) ? "screenshot" as const
      : gateItem(rm.file, type, rm.hash, rm.quality ?? {}, seenHashes, options.gate ?? DEFAULT_GATE);

    media.push({
      id, file: rm.file, type,
      source: rm.source ?? "whatsapp",
      timestamp, placement,
      sender: attach?.sender,
      durationSec: rm.durationSec,
      width: rm.width, height: rm.height,
      included: !dropReason,
      dropReason,
      voiceWorthSounding: rm.voiceWorthSounding,
      phash: rm.phash,
    });
  }

  // UNDATED ADDED PHOTOS BELONG TO THE TRIP, NOT TO TODAY. A camera-roll photo that lost its EXIF
  // (WhatsApp and Google Photos strip it on re-encode) has no capture time, so placement falls
  // through to the file's mtime — the UPLOAD moment. Dated "today", it sorts after every trip
  // photo: it lands past the send-off shot in a chronological cut, and forms a phantom one-day
  // cluster that the trip-window filter treats as a separate trip. Clamp those to the end of the
  // trip instead: still last (we genuinely don't know when it was taken), but inside the story.
  // TAP-TO-PLACE / MOVE. Runs for EVERY named photo, not only uploads: reordering a shot in the
  // reel is expressed the same way ("put it after that one"), and a manual instruction outranks
  // even a real EXIF timestamp. The chronological sort downstream then does the work — an explicit
  // `order` list would simply be re-sorted away (see trim.ts chronological()).
  if (options.placeAfter?.size) {
    const timeOf = new Map<string, number>();
    for (const m of media) if (m.timestamp) timeOf.set(m.file, Date.parse(m.timestamp));
    const when = placedTimes(options.placeAfter, timeOf);
    let placed = 0;
    for (const m of media) {
      const t = when.get(m.file);
      if (!t) continue;
      m.timestamp = t;
      m.placement = "manual";   // the user said so — the strongest signal there is
      placed++;
    }
    if (placed) console.error(`placed: ${placed} photo(s) between the shots they belong with`);
  }
  if (options.protectFiles?.size) {
    // TAP-TO-PLACE. An added photo has no capture time (WhatsApp strips EXIF), so by default it
    // lands at the end of the trip — which is honest but wrong, and it clumped every upload into
    // the tail of the reel. When the user has told us where a photo belongs ("after this shot"),
    // that IS its time: borrow the anchor's timestamp plus a second, and chronological ordering
    // does the rest with no special-casing anywhere downstream.
    const tripTimes = media
      .filter((m) => !options.protectFiles!.has(m.file) && m.timestamp)
      .map((m) => Date.parse(m.timestamp!))
      .filter((t) => !isNaN(t));
    if (tripTimes.length) {
      const tripEnd = Math.max(...tripTimes);
      let moved = 0;
      for (const m of media) {
        if (!options.protectFiles.has(m.file) || !m.timestamp) continue;
        // Only reposition guesses (mtime/unknown) — a real EXIF or dated filename is trusted.
        if (m.placement !== "mtime" && m.placement !== "unknown") continue;   // "user"/EXIF are trusted
        if (Date.parse(m.timestamp) <= tripEnd) continue;   // already inside the trip
        m.timestamp = new Date(tripEnd + ++moved * 1000).toISOString();
      }
      if (moved) console.error(`added photos: ${moved} undated shot(s) placed at the end of the trip`);
    }
  }

  // ADDED-PHOTO DEDUP. The user often adds a camera-roll photo that ALREADY came through the
  // chat (frequently the same shot — theirs at full quality, WhatsApp's recompressed). Protected
  // files skip the quality gates, so without this the reel would show the same shot twice. Rule:
  // in any exact-hash or near-identical (phash) pair involving an added file, the ADDED copy wins
  // (better quality + carries the user's priority) and the other is dropped. Duplicates AMONG the
  // newly loaded photos collapse too (the same shot picked twice from the camera roll) — keeping
  // the first. Only genuinely different photos survive, whatever their source.
  if (options.protectFiles?.size) {
    const prot = options.protectFiles;
    const hashOf = new Map(rawMedia.map((rm) => [rm.file, rm.hash]));
    const ham = (a: string, b: string) => { let d = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++; return d; };
    const seenAdded = new Map<string, true>();   // hash → an added copy already kept
    let dropped = 0;
    for (const p of media) {
      if (!prot.has(p.file) || !p.included) continue;
      const h = hashOf.get(p.file);
      if (h) {
        if (seenAdded.has(h)) { p.included = false; p.dropReason = "duplicate"; dropped++; continue; }
        seenAdded.set(h, true);
      }
      for (const m of media) {
        if (m === p || !m.included) continue;
        // Another ADDED photo: only collapse it if it comes LATER (keep the first of the pair);
        // a chat photo always yields to the added copy.
        const otherAdded = prot.has(m.file);
        if (otherAdded && media.indexOf(m) < media.indexOf(p)) continue;
        const sameBytes = !!h && hashOf.get(m.file) === h;
        // NEAR-duplicates only against a CHAT photo ("my upload is the shot the group already
        // posted"). Between two of the user's OWN uploads, only identical bytes count — they picked
        // every one of those on purpose, and the perceptual hash can't be trusted to overrule that:
        // on a real 44-photo upload the old ≤5 check (no time window; unrelated holiday photos sit at
        // a median distance of ~8) hid 31 different photos, and even the strict ≤1 matched a family
        // selfie to an empty beach. A duplicate left in is a tile to untick; a photo wrongly hidden
        // is a moment the user never sees again.
        const nearDup = !sameBytes && !otherAdded && m.type === "image" && p.type === "image" &&
          usablePhash(m.phash) && usablePhash(p.phash) && ham(m.phash, p.phash) <= PHASH_MAX_DISTANCE;
        if (sameBytes || nearDup) { m.included = false; m.dropReason = "duplicate"; dropped++; }
      }
    }
    if (dropped) console.error(`added-photo dedup: ${dropped} duplicate${dropped > 1 ? "s" : ""} removed (added copies win)`);
  }

  // BURST DEDUP. sha256 only catches byte-identical files, so WhatsApp burst frames (WA0024 /
  // WA0026, taken seconds apart) both survived and the reel showed the same moment twice in a row.
  // This has to run HERE, not in extract: a WhatsApp file's mtime is the unzip time (identical for
  // every file) and its name carries no capture time — only the placed timeline timestamp is real.
  markBurstDuplicates(media, options.protectFiles);

  // 3. Link each attaching message to its media id (messages[] excludes system lines,
  //    so re-walk the non-system lines in the same order they were pushed).
  let li = 0;
  for (const l of lines) {
    if (l.systemLine) continue;
    const msg = messages[li++];
    if (l.attachedFile) msg.attachesMediaId = fileToId.get(l.attachedFile);
  }

  // 4. Time-order media (placed first, unplaced tray last) and messages.
  const placed = media.filter((m) => m.timestamp).sort((a, b) => a.timestamp!.localeCompare(b.timestamp!));
  const unplaced = media.filter((m) => !m.timestamp);
  const orderedMedia = [...placed, ...unplaced];
  messages.sort((a, b) => (a.timestamp || "").localeCompare(b.timestamp || ""));

  // 5. Reaction→photo proximity mapping (honest reply signal).
  const replyCounts = mapReplies(orderedMedia, messages, options.reply ?? DEFAULT_REPLY);

  const timeline: Timeline = {
    source: "whatsapp",
    chatName: options.chatName,
    media: orderedMedia,
    messages,
  };
  return { timeline, replyCounts };
}

// Adapter contract: a real extractor (unzip + exifr + ffprobe + sharp) produces RawMedia
// for each archive entry, then calls ingest(). Defined here so the worker depends on a
// stable seam, not on native libs leaking into the pipeline.
export type MediaExtractor = (archivePath: string) => Promise<{ chatText: string; media: RawMedia[] }>;
