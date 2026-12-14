// The StoryBrief is the output of the Story Intelligence phase (Phase 4): the AI's
// structured *understanding* of the trip — read from the chat + media + reaction
// signals. It is the sole input to the Story Engine (Phase 5), which turns it into
// an EditPlan. See docs/superpowers/specs/2026-06-18-tripreel-design.md §3 and the
// validated real-trip sample docs/superpowers/poc-samples/story-brief-paros.json.

import { MediaType } from "../editplan/types";

export type EventType = "emotional_peak" | "motif" | "moment";
// Where the engine MUST place an event. "drop" = the music's drop (the climax slot).
export type PlaceOn = "drop" | "peak" | "send_off";

// How a caption was paired to its photo. IMPORTANT: a standard WhatsApp `_chat.txt`
// export carries NO structured replies, quoted-message links, "Forwarded" tags, or
// emoji reactions — those are UI/DB-only and do not survive the export. So pairing is
// a heuristic: "proximity" = a message sent right after the photo (our default reply
// signal); "sender" = same author; "manual" = user-pinned in the Advanced UI. "reply"
// is reserved for richer future sources (non-export) that actually preserve threading.
export type CaptionMatch = "proximity" | "sender" | "reply" | "manual";

// An entry in the media catalog. Optional: a brief with no catalog is treated as all
// images (back-compatible with the still-only POC). `voice_worth_sounding` is the
// audio-analysis verdict that this clip's own sound (singing/toast/laughter) is worth
// featuring as nat-sound.
export interface MediaAsset {
  id: string;
  type: MediaType;
  durationSec?: number;
  voice_worth_sounding?: boolean;
  note?: string;
}

export interface TripWindow { start: string; end: string; }
export interface AtmosphereMatch { music_feel: string; bpm: number; }
export interface Trip {
  destination: string;
  group: string;
  window: TripWindow;
  vibe: string;
  atmosphere_match: AtmosphereMatch;
}

// Informational: what the Story Intelligence phase decided to drop. The Brief already
// only surfaces in-trip media elsewhere, so the engine doesn't re-filter on this — it
// is carried for the Advanced selection UI and for explainability.
export interface Exclusions {
  pre_trip_planning?: { range?: string; reason?: string };
  post_trip?: { range?: string; reason?: string };
  quality?: string[];
}

export interface Place { name: string; media: string[]; }

// Diegetic audio worth featuring for an event (e.g. the group singing happy birthday).
// `mediaId` may point at a voice note / audio asset to overlay; omit it to use the
// event's own video clip's embedded audio.
export interface EventAudio { mediaId?: string; reason?: string; }

export interface BriefEvent {
  name: string;
  type: EventType;
  media: string[];
  evidence?: string[];
  // Forces the compiler to place this event at a specific structural slot.
  place_on?: PlaceOn;
  // Nat-sound intent: this event has sound worth featuring (ducks the music bed).
  audio?: EventAudio;
}

// A moment the group itself loved most. `reactions` is a HEURISTIC reply-adjacency
// count (replies/messages clustered around the photo) — NOT true WhatsApp emoji
// reactions, which the text export does not contain (see CaptionMatch). `must_include`
// moments are a hard contract: the compiler is REQUIRED to place them (§3).
export interface CrowdFavorite {
  media: string;
  reactions: number;
  must_include?: boolean;
  note?: string;
}

// A real chat message paired to the exact photo it reacted to (reaction→photo mapping,
// proven from the WhatsApp export). `reacted_to` ⇒ render as a WhatsApp-style bubble.
export interface BriefCaption {
  media: string;
  text: string;
  sender?: string;
  time?: string;
  reacted_to?: boolean;
  event?: string;
  // An editorial role hint (e.g. this line is the "send_off").
  role?: PlaceOn;
  // How this message was paired to the photo (defaults to "proximity"). Honest
  // provenance for the reply heuristic — see CaptionMatch.
  matchedBy?: CaptionMatch;
}

export interface StoryBrief {
  trip: Trip;
  exclusions?: Exclusions;
  // Optional media catalog (types/durations/audio verdicts). Absent ⇒ all images.
  media?: MediaAsset[];
  places: Place[];
  events: BriefEvent[];
  crowd_favorites: CrowdFavorite[];
  motifs_jokes?: string[];
  captions: BriefCaption[];
  // Human-readable recommended arc (descriptive, not media ids). Advisory.
  arc?: string[];
  notes_for_advanced_ui?: string;
}

const EVENT_TYPES: EventType[] = ["emotional_peak", "motif", "moment"];
const PLACE_ON: PlaceOn[] = ["drop", "peak", "send_off"];
const MEDIA_TYPES: MediaType[] = ["image", "video", "audio"];
const CAPTION_MATCH: CaptionMatch[] = ["proximity", "sender", "reply", "manual"];

function asArray(v: unknown, what: string): unknown[] {
  if (!Array.isArray(v)) throw new Error(`StoryBrief.${what} must be an array`);
  return v;
}

// Parse + validate untrusted JSON (LLM output or a hand-authored brief) into a
// StoryBrief. Strict enough to catch shape mistakes early — a bad brief should fail
// here, not deep inside the compiler. The `_comment` keys in the sample JSON are
// ignored (extra keys are allowed).
export function loadStoryBrief(input: unknown): StoryBrief {
  const b = input as StoryBrief;
  if (!b || typeof b !== "object") throw new Error("StoryBrief must be an object");

  const t = b.trip;
  if (!t || typeof t !== "object") throw new Error("StoryBrief.trip is required");
  if (!t.destination) throw new Error("StoryBrief.trip.destination is required");
  if (!t.window || !t.window.start || !t.window.end)
    throw new Error("StoryBrief.trip.window {start,end} is required");

  if (b.media != null) {
    for (const [i, a] of asArray(b.media, "media").entries()) {
      const asset = a as MediaAsset;
      if (!asset.id) throw new Error(`media[${i}] missing id`);
      if (!MEDIA_TYPES.includes(asset.type)) throw new Error(`media[${i}] invalid type: ${asset.type}`);
    }
  }
  for (const [i, p] of asArray(b.places, "places").entries()) {
    const pl = p as Place;
    if (!pl.name) throw new Error(`places[${i}] missing name`);
    if (!Array.isArray(pl.media)) throw new Error(`places[${i}] missing media[]`);
  }
  for (const [i, e] of asArray(b.events, "events").entries()) {
    const ev = e as BriefEvent;
    if (!ev.name) throw new Error(`events[${i}] missing name`);
    if (!EVENT_TYPES.includes(ev.type)) throw new Error(`events[${i}] invalid type: ${ev.type}`);
    if (!Array.isArray(ev.media)) throw new Error(`events[${i}] missing media[]`);
    if (ev.place_on && !PLACE_ON.includes(ev.place_on))
      throw new Error(`events[${i}] invalid place_on: ${ev.place_on}`);
  }
  for (const [i, c] of asArray(b.crowd_favorites, "crowd_favorites").entries()) {
    const cf = c as CrowdFavorite;
    if (!cf.media) throw new Error(`crowd_favorites[${i}] missing media`);
    if (typeof cf.reactions !== "number") throw new Error(`crowd_favorites[${i}] missing reactions`);
  }
  for (const [i, c] of asArray(b.captions, "captions").entries()) {
    const cap = c as BriefCaption;
    if (!cap.media) throw new Error(`captions[${i}] missing media`);
    if (!cap.text) throw new Error(`captions[${i}] missing text`);
    if (cap.role && !PLACE_ON.includes(cap.role))
      throw new Error(`captions[${i}] invalid role: ${cap.role}`);
    if (cap.matchedBy && !CAPTION_MATCH.includes(cap.matchedBy))
      throw new Error(`captions[${i}] invalid matchedBy: ${cap.matchedBy}`);
  }

  // Source media must exist somewhere for the engine to have anything to place.
  const anyMedia =
    b.places.some((p) => p.media.length) ||
    b.events.some((e) => e.media.length) ||
    b.crowd_favorites.length;
  if (!anyMedia) throw new Error("StoryBrief has no media in places/events/crowd_favorites");

  return b;
}
