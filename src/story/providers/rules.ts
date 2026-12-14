import { StoryBrief, BriefCaption, BriefEvent } from "../brief";
import {
  LLMProvider, Curation, CuratedMoment, CurateOptions, Length, NatSoundIntent,
} from "../provider";
import { Energy, MediaType } from "../../editplan/types";
import { templateForVibe } from "../templates";

// How many media moments to keep, by length. The compile-time beat budget governs the
// final runtime; this keeps the *shareable* cut punchy (§4 length framing: free ~60s,
// paid up to 3min). Title/drop/send-off are always kept on top of the journey cap.
const JOURNEY_CAP: Record<Length, number> = { short: 16, long: 36 };

// Scenic "wow / hold" places get a warm (longer) beat; everything else is montage-high.
const SCENIC = /villa|pool|town|alley|harbor|harbour|beach|cove|water|sunset|golden|reveal/i;

// ─────────────────────────────────────────────────────────────────────────────
// RulesProvider — the default, deterministic, offline LLMProvider adapter.
//
// It performs the *editorial* job (which moments, order, captions, energy, vibe →
// template) purely from the StoryBrief's already-structured intelligence. Because it
// is deterministic, the whole Story Engine is golden-testable end-to-end without any
// network. A real multimodal adapter implements the same `curate()` and swaps in
// behind the LLMProvider boundary — its output replaces this, the engine below is
// untouched.
// ─────────────────────────────────────────────────────────────────────────────
export class RulesProvider implements LLMProvider {
  readonly name = "rules";

  async curate(brief: StoryBrief, options: CurateOptions): Promise<Curation> {
    const length: Length = options.length ?? "short";
    const template =
      options.template ??
      templateForVibe(brief.trip.atmosphere_match?.music_feel, brief.trip.vibe);

    const captionFor = buildCaptionIndex(brief);
    const mediaTypeOf = buildMediaIndex(brief);
    const seen = new Set<string>();
    const moments: CuratedMoment[] = [];

    const push = (m: CuratedMoment): boolean => {
      if (!m.mediaId || seen.has(m.mediaId)) return false;
      seen.add(m.mediaId);
      // Stamp the media type from the catalog (default image) so the compiler can pick
      // the still vs. video render path.
      if (!m.mediaType) m.mediaType = mediaTypeOf(m.mediaId);
      moments.push(m);
      return true;
    };

    // The structural anchors — resolve them first so the journey can route around them.
    const dropEvent = findDropEvent(brief);
    const dropMedia = new Set(dropEvent?.media ?? []);
    const sendOff = findSendOff(brief);
    const reserved = new Set<string>([...dropMedia, ...(sendOff ? [sendOff.media] : [])]);

    // 1. HOOK — open on the first arrival/flight shot, never a title card (§4).
    const hookMedia = brief.places[0]?.media.find((id) => !reserved.has(id));
    if (hookMedia) {
      push({ mediaId: hookMedia, role: "hook", energy: "high", caption: captionFor(hookMedia) });
    }

    // 2. JOURNEY — itinerary spine (places in order) + woven motif/moment events.
    const journeySources: { name: string; media: string[] }[] = [
      ...brief.places.map((p) => ({ name: p.name, media: p.media })),
      ...brief.events
        .filter((e) => e.type === "motif" || e.type === "moment")
        .map((e) => ({ name: e.name, media: e.media })),
    ];
    const cap = JOURNEY_CAP[length];
    for (const src of journeySources) {
      const energy: Energy = SCENIC.test(src.name) ? "warm" : "high";
      for (const id of src.media) {
        if (reserved.has(id)) continue;
        if (moments.filter((m) => m.role === "journey").length >= cap) break;
        push({ mediaId: id, role: "journey", energy, caption: captionFor(id) });
      }
    }

    // 3. MUST-INCLUDES — data-driven crowd favourites are a hard contract. Any that the
    //    journey didn't already place (and that isn't the drop/send-off) is injected,
    //    given a warm hold (the group loved it), and flagged so the compiler keeps it.
    for (const cf of brief.crowd_favorites) {
      if (!cf.must_include || reserved.has(cf.media)) continue;
      if (seen.has(cf.media)) {
        const existing = moments.find((m) => m.mediaId === cf.media);
        if (existing) existing.mustInclude = true;
        continue;
      }
      push({
        mediaId: cf.media, role: "journey", energy: "warm",
        caption: captionFor(cf.media), mustInclude: true,
      });
    }

    // 4. BUILD-UP — flag the last journey shot as the accelerating ramp into the drop.
    const lastJourney = [...moments].reverse().find((m) => m.role === "journey");
    if (lastJourney && dropMedia.size) {
      lastJourney.isBuildup = true;
      lastJourney.energy = "high";
    }

    // 5. DROP + CLIMAX — the emotional-peak event lands on the music's drop. First shot
    //    is the boom; the rest hold as the celebration climax. If the event has sound
    //    worth featuring (e.g. the group singing happy birthday), the boom shot also
    //    carries nat-sound that ducks the music bed.
    if (dropEvent) {
      const natSound = natSoundForEvent(dropEvent, mediaTypeOf);
      dropEvent.media.forEach((id, i) => {
        push({
          mediaId: id, role: "peak", energy: "calm",
          caption: captionFor(id), isDrop: i === 0, mustInclude: true,
          natSound: i === 0 ? natSound : undefined,
        });
      });
    }

    // 6. SEND-OFF — a distinct calm closing shot carrying the loved last line. If the
    //    tagged send-off photo is already used (e.g. the closing line sits on a birthday
    //    shot that's also the drop), fall back to the last unused shot in the itinerary so
    //    the film always ends on its own frame — the line still rides it.
    if (sendOff) {
      let soMedia = sendOff.media;
      if (seen.has(soMedia)) {
        // Prefer a late shot from the itinerary spine; else any unused shot from the full
        // catalog — so the closing frame is always distinct from the drop.
        const spine = brief.places.flatMap((p) => p.media);
        const pool = [...spine, ...(brief.media ?? []).map((a) => a.id)];
        soMedia = [...pool].reverse().find((id) => !seen.has(id)) ?? soMedia;
      }
      push({
        mediaId: soMedia, role: "send_off", energy: "warm",
        caption: captionFor(soMedia) ?? sendOff.caption, mustInclude: true,
      });
    }

    const title = tripTitle(brief);
    return {
      title,
      template,
      // The catalog track is chosen by mood downstream (the music picker); the engine
      // only needs a stable handle here — its pre-analyzed beat map drives compile timing.
      music: "music/track.mp3",
      moments,
      // No opening title card by design — open on the strongest moment (§4). Closing
      // card carries the viral CTA.
      endTitle: {
        title,
        subtitle: sendOff?.caption?.text,
        url: options.ctaUrl,
      },
    };
  }
}

// ── helpers ──────────────────────────────────────────────────────────────────

function buildCaptionIndex(brief: StoryBrief): (mediaId: string) => BriefCaption | undefined {
  const idx = new Map<string, BriefCaption>();
  for (const c of brief.captions) if (!idx.has(c.media)) idx.set(c.media, c);
  return (mediaId: string) => idx.get(mediaId);
}

// Media-type resolver from the optional catalog (default "image" when absent/unknown —
// back-compatible with briefs that predate the catalog).
function buildMediaIndex(brief: StoryBrief): (mediaId: string) => MediaType {
  const idx = new Map<string, MediaType>();
  for (const a of brief.media ?? []) idx.set(a.id, a.type);
  return (mediaId: string) => idx.get(mediaId) ?? "image";
}

// Resolve nat-sound intent for an event. Prefer an explicitly referenced audio asset
// (a voice note); else, if the event has an `audio` hint and its lead shot is a video,
// feature that video's own embedded sound. No audio hint ⇒ no nat-sound.
function natSoundForEvent(
  ev: BriefEvent,
  mediaTypeOf: (id: string) => MediaType,
): NatSoundIntent | undefined {
  if (!ev.audio) return undefined;
  // An explicitly-attached clip's audio (a voice note, or a video's track — e.g. the
  // birthday singing) is mixed over the (possibly still-photo) drop.
  if (ev.audio.mediaId) {
    const t = mediaTypeOf(ev.audio.mediaId);
    if (t === "audio" || t === "video") return { mediaId: ev.audio.mediaId };
  }
  const lead = ev.media[0];
  if (lead && mediaTypeOf(lead) === "video") return {}; // use the drop clip's own audio
  return undefined;
}

// The drop is the explicitly-placed event, else the first emotional_peak event.
function findDropEvent(brief: StoryBrief): BriefEvent | undefined {
  return (
    brief.events.find((e) => e.place_on === "drop") ??
    brief.events.find((e) => e.type === "emotional_peak")
  );
}

// The send-off is the caption tagged role:"send_off"; fall back to the highest-reaction
// crowd favourite carrying a note about closing/perfection.
function findSendOff(brief: StoryBrief): { media: string; caption?: BriefCaption } | undefined {
  const tagged = brief.captions.find((c) => c.role === "send_off");
  if (tagged) return { media: tagged.media, caption: tagged };
  const noted = [...brief.crowd_favorites]
    .filter((c) => /send-?off|perfect|closing|מושלם/i.test(c.note ?? ""))
    .sort((a, b) => b.reactions - a.reactions)[0];
  if (noted) {
    const cap = brief.captions.find((c) => c.media === noted.media);
    return { media: noted.media, caption: cap };
  }
  return undefined;
}

function tripTitle(brief: StoryBrief): string {
  const place = brief.trip.destination.split(",")[0].trim();
  const year = brief.trip.window.start.slice(0, 4);
  return year ? `${place} ${year}` : place;
}
