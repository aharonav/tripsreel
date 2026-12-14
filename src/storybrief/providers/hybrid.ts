import { Timeline, includedMedia } from "../../ingest/timeline";
import { StoryBrief, BriefCaption } from "../../story/brief";
import { BriefProvider, BriefSignals } from "../provider";
import { HeuristicBriefProvider } from "../heuristic";

// HybridBriefProvider — the production Story Intelligence: combine the two providers'
// complementary strengths (proven on the real Paros data).
//
//   • A multimodal model (Gemini) understands the STORY: trip window (drops pre-trip
//     planning), destination, vibe, named itinerary, and the emotional peak / drop.
//   • The deterministic pipeline owns GROUNDED facts the model can't reconstruct: the
//     exact reaction→photo captions and reaction-ranked crowd favourites, plus the media
//     catalog (types + "voice worth sounding") read from the real files.
//
// We run both and merge: model structure ⊕ deterministic captions/favourites, filtering any
// media ids the model hallucinated. Hidden behind the BriefProvider boundary like the rest.

export interface HybridOptions {
  structure: BriefProvider;   // multimodal provider (e.g. GeminiBriefProvider)
  grounded?: BriefProvider;   // deterministic provider for captions/favourites (default heuristic)
}

export class HybridBriefProvider implements BriefProvider {
  readonly name = "hybrid";
  private grounded: BriefProvider;
  constructor(private opts: HybridOptions) {
    this.grounded = opts.grounded ?? new HeuristicBriefProvider();
  }

  async generate(timeline: Timeline, signals: BriefSignals): Promise<StoryBrief> {
    // Run both in parallel, but NEVER let a flaky model response (e.g. malformed JSON) kill the
    // reel: if the structure provider fails, degrade gracefully to the deterministic heuristic.
    const [sRes, gRes] = await Promise.allSettled([
      this.opts.structure.generate(timeline, signals),
      this.grounded.generate(timeline, signals),
    ]);
    if (gRes.status !== "fulfilled") throw gRes.reason;  // heuristic is our floor; a failure here is real
    if (sRes.status !== "fulfilled") {
      console.error(`hybrid: structure provider failed — using heuristic structure only. ${(sRes.reason as Error)?.message ?? sRes.reason}`);
      return gRes.value;
    }
    return mergeBriefs(sRes.value, gRes.value, timeline);
  }
}

// Merge a model "structure" brief with a deterministic "grounded" brief. Pure + testable.
export function mergeBriefs(structure: StoryBrief, grounded: StoryBrief, timeline: Timeline): StoryBrief {
  const valid = new Set(includedMedia(timeline).map((m) => m.id));
  const keep = (ids: string[]) => ids.filter((id) => valid.has(id));

  // Places/events come from the model (named itinerary, the drop) — but filter hallucinated
  // ids and fall back to the deterministic version if the model's survives empty.
  const places = structure.places
    .map((p) => ({ ...p, media: keep(p.media) }))
    .filter((p) => p.media.length);
  const events = structure.events
    .map((e) => ({ ...e, media: keep(e.media) }))
    .filter((e) => e.media.length);

  // THE DROP is "the moment" — and that's a DATA question (what did the group react to? what has
  // featured sound, e.g. the birthday singing?), not a look question. Gemini only sees stills, so it
  // can't pick a video climax at all and sometimes lands the drop on a photo NOBODY reacted to.
  // Re-anchor the drop by blending three signals, then take the winner:
  //   • reactions (the group's own vote — works on photos AND videos)
  //   • a voice-worth video (a real live event: singing, a toast, cheering)
  //   • Gemini's pick (it thought this still looked climactic — a real but weaker signal)
  const drop = events.find((e) => e.place_on === "drop") ?? events.find((e) => e.type === "emotional_peak");
  const reactionsOf = new Map<string, number>();
  for (const msg of timeline.messages) {
    if (msg.repliesToMediaId) reactionsOf.set(msg.repliesToMediaId, (reactionsOf.get(msg.repliesToMediaId) ?? 0) + 1);
  }
  const voiceVids = new Set((grounded.media ?? []).filter((a) => a.voice_worth_sounding && a.type === "video").map((a) => a.id));
  const geminiDropId = drop?.media[0];
  const groundedPeak = grounded.events.find((e) => e.place_on === "drop") ?? grounded.events.find((e) => e.type === "emotional_peak");
  const candidates = new Set(
    [geminiDropId, groundedPeak?.media[0], ...voiceVids].filter((id): id is string => !!id && valid.has(id)),
  );
  // TRUST Gemini's pick heavily — it SEES the photos, so its climax (e.g. the birthday cake) is a
  // strong visual judgment, and it just needs to survive a reaction sanity-check. Weight 40 means a
  // decently-liked Gemini pick (the cake, 3 reactions → 70) beats a prettier beach shot (6 reactions
  // → 60), while a Gemini pick NOBODY reacted to (0 → 40) still loses to that beach shot — which is
  // the original bug this re-anchor exists to catch. Textual "mazel tov" keywords are NOT used: in a
  // real chat they're a running joke and pointed the drop at a pre-trip congrats photo.
  const scoreDrop = (id: string) =>
    (reactionsOf.get(id) ?? 0) * 10 + (voiceVids.has(id) ? 20 : 0) + (id === geminiDropId ? 40 : 0);
  let bestDropId: string | undefined;
  let bestScore = -1;
  for (const id of candidates) {
    const sc = scoreDrop(id);
    if (sc > bestScore) { bestScore = sc; bestDropId = id; }
  }

  if (bestDropId) {
    // Rebuild the drop as a SINGLE hero shot. Earlier this kept the model's old drop as a trailing
    // media id, which the engine then rendered as a SECOND "peak" (6-beat hold) — starving the beat
    // budget and cramming the tail. The drop is one shot; if a voice-worth video is near it, that
    // clip's sound rides the drop and ducks the music.
    const audioVid = voiceVids.has(bestDropId) ? bestDropId : nearestVoiceWorthVideo(grounded, timeline, bestDropId);
    const rebuilt = {
      name: drop?.name ?? "the moment", type: "emotional_peak" as const, place_on: "drop" as const,
      media: [bestDropId],
      audio: audioVid ? { mediaId: audioVid, reason: "feature this clip's sound over the drop" } : drop?.audio,
    };
    if (drop) Object.assign(drop, rebuilt);
    else events.push(rebuilt);
    if (bestDropId !== geminiDropId) {
      console.error(`drop re-anchored: ${geminiDropId ?? "none"} → ${bestDropId} (reactions=${reactionsOf.get(bestDropId) ?? 0}${voiceVids.has(bestDropId) ? ", voice-worth video" : ""})`);
    } else {
      console.error(`drop: kept Gemini's pick ${bestDropId} (reactions=${reactionsOf.get(bestDropId) ?? 0})`);
    }
  }

  return {
    trip: structure.trip,                                   // window/destination/vibe — the model
    media: grounded.media ?? structure.media,               // catalog from the real files
    places: places.length ? places : grounded.places,
    events: events.length ? events : grounded.events,
    crowd_favorites: grounded.crowd_favorites,              // reaction-ranked (the flywheel signal)
    captions: ensureSendOff(
      mergeCaptions(grounded.captions, structure.captions, valid), grounded, valid),
    motifs_jokes: structure.motifs_jokes ?? grounded.motifs_jokes,
    exclusions: grounded.exclusions ?? structure.exclusions,
    arc: structure.arc ?? grounded.arc,
  };
}

// Guarantee the film has a closing line: if the merge produced no send_off-tagged caption,
// adopt one from either source (model first), tagging it. Keeps the send-off from being
// lost when the model and the deterministic pass disagree on the closing shot.
function ensureSendOff(caps: BriefCaption[], grounded: StoryBrief, valid: Set<string>): BriefCaption[] {
  if (caps.some((c) => c.role === "send_off")) return caps;
  // Only a REAL (grounded) message can be the closing line — never model-authored text.
  const donor = grounded.captions.find((c) => c.role === "send_off" && valid.has(c.media));
  if (!donor) return caps;
  const existing = caps.find((c) => c.media === donor.media);
  if (existing) existing.role = "send_off";
  else caps.push({ ...donor, role: "send_off", matchedBy: donor.matchedBy ?? "manual" });
  return caps;
}

// Pick the voice-worth-sounding video closest in time to the drop shot (so the birthday
// clip — not some unrelated video — is what we feature). Returns undefined if none.
function nearestVoiceWorthVideo(grounded: StoryBrief, timeline: Timeline, dropMediaId?: string): string | undefined {
  const vids = (grounded.media ?? []).filter((a) => a.voice_worth_sounding && a.type === "video").map((a) => a.id);
  if (!vids.length) return undefined;
  const ts = (id?: string) => { const m = timeline.media.find((x) => x.id === id); return m?.timestamp ? Date.parse(m.timestamp) : NaN; };
  const dropT = ts(dropMediaId);
  if (isNaN(dropT)) return vids[0];
  return vids.reduce((best, id) => (Math.abs(ts(id) - dropT) < Math.abs(ts(best) - dropT) ? id : best), vids[0]);
}

// Deterministic captions are the base (exact reaction→photo mapping). Overlay the model's
// editorial role tags (e.g. send_off), and add any model captions for photos the
// deterministic pass didn't caption. One caption per media id.
function mergeCaptions(grounded: BriefCaption[], model: BriefCaption[], valid: Set<string>): BriefCaption[] {
  const byMedia = new Map<string, BriefCaption>();
  for (const c of grounded) if (valid.has(c.media) && !byMedia.has(c.media)) byMedia.set(c.media, { ...c });
  for (const c of model) {
    if (!valid.has(c.media)) continue;
    // Adopt only the model's role tag on a REAL message; NEVER add model-authored caption text —
    // captions are verbatim chat messages in their original language, not invented/translated text.
    const existing = byMedia.get(c.media);
    if (existing && c.role && !existing.role) existing.role = c.role;
  }
  return [...byMedia.values()];
}
