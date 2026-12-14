import { Timeline, MediaItem, includedMedia } from "../ingest/timeline";
import {
  StoryBrief, Place, BriefEvent, CrowdFavorite, BriefCaption, MediaAsset,
} from "../story/brief";
import { BriefProvider, BriefSignals } from "./provider";

// HeuristicBriefProvider — the default, deterministic Story Intelligence adapter.
//
// It builds a StoryBrief from the Timeline + reply signals WITHOUT a vision model: the
// trip window from media dates, an itinerary spine by time-gap clustering, crowd
// favourites by reaction count, captions from the proximity-mapped replies, and an
// emotional-peak/drop from the most-loved or "voice-worth-sounding" moment (e.g. the
// birthday video). A real multimodal provider does better at places/events/destination
// (it sees the photos); this proves the pipeline end-to-end and is a sane fallback.

export interface HeuristicConfig {
  clusterGapHours: number; // a time gap larger than this starts a new "place" cluster
  maxFavorites: number;    // how many crowd favourites to surface
  mustIncludeMinReactions: number; // reaction count that promotes to must_include
}
export const DEFAULT_HEURISTIC: HeuristicConfig = {
  clusterGapHours: 6, maxFavorites: 6, mustIncludeMinReactions: 2,
};

export class HeuristicBriefProvider implements BriefProvider {
  readonly name = "heuristic";
  constructor(private cfg: HeuristicConfig = DEFAULT_HEURISTIC) {}

  async generate(timeline: Timeline, signals: BriefSignals): Promise<StoryBrief> {
    const cfg = this.cfg;
    const included = includedMedia(timeline).filter((m) => m.timestamp);
    const visuals = included.filter((m) => m.type !== "audio");
    const reactions = signals.replyCounts;

    // 1. Trip window — first → last included media date.
    const dates = included.map((m) => m.timestamp!).sort();
    const window = {
      start: (dates[0] ?? "").slice(0, 10),
      end: (dates[dates.length - 1] ?? "").slice(0, 10),
    };

    // 2. Itinerary spine — cluster visuals by time gaps into ordered "places".
    const places = clusterPlaces(visuals, cfg.clusterGapHours);

    // 3. Crowd favourites — by reaction count, must_include the most-loved.
    const ranked = [...visuals]
      .map((m) => ({ m, r: reactions.get(m.id) ?? 0 }))
      .filter((x) => x.r > 0)
      .sort((a, b) => b.r - a.r || a.m.id.localeCompare(b.m.id))
      .slice(0, cfg.maxFavorites);
    const crowd_favorites: CrowdFavorite[] = ranked.map((x) => ({
      media: x.m.id, reactions: x.r, must_include: x.r >= cfg.mustIncludeMinReactions,
    }));

    // 4. Captions — the proximity-mapped reply text → its photo, with provenance.
    const captions: BriefCaption[] = [];
    for (const msg of timeline.messages) {
      if (!msg.repliesToMediaId || !msg.text.trim()) continue;
      captions.push({
        media: msg.repliesToMediaId, text: msg.text.trim(),
        sender: msg.sender || undefined, reacted_to: true, matchedBy: msg.replyMatch ?? "proximity",
      });
    }

    // 5. Events — emotional-peak/drop = the most-loved moment, but PREFER a clip the
    //    audio analysis flagged "worth sounding" (e.g. the birthday singing) so the drop
    //    lands with nat-sound. Send-off = the loved closing moment.
    const events: BriefEvent[] = [];
    const peak = pickPeak(visuals, reactions);
    if (peak) {
      const ev: BriefEvent = { name: "the moment", type: "emotional_peak", media: [peak.id], place_on: "drop" };
      if (peak.voiceWorthSounding) ev.audio = { reason: "this clip's own sound is worth featuring on the drop" };
      events.push(ev);
    }
    const sendOff = pickSendOff(visuals, reactions, peak?.id);
    if (sendOff) {
      // Tag a REAL closing message as the send-off; if there's none, close on the shot without
      // inventing a line — never hardcode English text (the chat may be in any language).
      const cap = captions.find((c) => c.media === sendOff.id);
      if (cap) cap.role = "send_off";
    }

    // 6. Media catalog — types + durations + nat-sound verdicts for the Story Engine.
    const media: MediaAsset[] = included.map((m) => assetOf(m));

    const brief: StoryBrief = {
      trip: {
        destination: signals.destination ?? timeline.chatName ?? "Your Trip",
        group: timeline.chatName ?? "the group",
        window,
        vibe: signals.vibe ?? "warm, playful, fun",
        atmosphere_match: { music_feel: "driving/energetic", bpm: signals.bpm ?? 120 },
      },
      media,
      places,
      events,
      crowd_favorites,
      captions,
      exclusions: {
        quality: ["blurry", "duplicate", "screenshots"],
      },
    };
    return brief;
  }
}

// ── helpers (pure) ─────────────────────────────────────────────────────────────

function assetOf(m: MediaItem): MediaAsset {
  const a: MediaAsset = { id: m.id, type: m.type };
  if (m.durationSec != null) a.durationSec = m.durationSec;
  if (m.voiceWorthSounding) a.voice_worth_sounding = true;
  return a;
}

// Group time-ordered visuals into clusters separated by gaps > gapHours. Each cluster is
// a "place" in the itinerary spine, named by its date.
export function clusterPlaces(visuals: MediaItem[], gapHours: number): Place[] {
  const sorted = [...visuals].sort((a, b) => a.timestamp!.localeCompare(b.timestamp!));
  const places: Place[] = [];
  let cur: MediaItem[] = [];
  let lastT = 0;
  const flush = () => {
    if (!cur.length) return;
    const day = cur[0].timestamp!.slice(0, 10);
    places.push({ name: `Day ${places.length + 1} — ${day}`, media: cur.map((m) => m.id) });
    cur = [];
  };
  for (const m of sorted) {
    const t = Date.parse(m.timestamp!);
    if (cur.length && (t - lastT) / 3_600_000 > gapHours) flush();
    cur.push(m);
    lastT = t;
  }
  flush();
  return places;
}

// Highest-reaction visual; tie-break toward a voice-worth-sounding clip (better drop).
function pickPeak(visuals: MediaItem[], reactions: Map<string, number>): MediaItem | undefined {
  let best: MediaItem | undefined;
  let bestScore = -1;
  for (const m of visuals) {
    const score = (reactions.get(m.id) ?? 0) * 10 + (m.voiceWorthSounding ? 5 : 0);
    if (score > bestScore) { bestScore = score; best = m; }
  }
  return bestScore > 0 ? best : undefined;
}

// The loved closing moment: the most-reacted visual in the LAST third of the trip,
// excluding the peak. Falls back to the final visual.
function pickSendOff(visuals: MediaItem[], reactions: Map<string, number>, peakId?: string): MediaItem | undefined {
  if (!visuals.length) return undefined;
  const tail = visuals.slice(Math.floor(visuals.length * 2 / 3)).filter((m) => m.id !== peakId);
  if (!tail.length) return visuals[visuals.length - 1];
  return tail.reduce((best, m) =>
    (reactions.get(m.id) ?? 0) > (reactions.get(best.id) ?? 0) ? m : best, tail[tail.length - 1]);
}
