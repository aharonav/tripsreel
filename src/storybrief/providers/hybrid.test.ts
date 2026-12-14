import { describe, it, expect } from "vitest";
import { mergeBriefs, HybridBriefProvider } from "./hybrid";
import { BriefProvider } from "../provider";
import { StoryBrief } from "../../story/brief";
import { Timeline } from "../../ingest/timeline";

function timeline(): Timeline {
  const mk = (id: string) => ({ id, file: `${id}.jpg`, type: "image" as const, source: "whatsapp" as const, placement: "message" as const, included: true, timestamp: "2026-06-02T10:00:00" });
  return { source: "whatsapp", media: [mk("m1"), mk("m2"), mk("m3")], messages: [] };
}

// Model: great structure (window trimmed, named places, birthday drop), few captions, and
// one HALLUCINATED id (m99) that must be filtered out.
const structure: StoryBrief = {
  trip: { destination: "Paros, Greece", group: "crew", window: { start: "2026-06-02", end: "2026-06-09" },
    vibe: "villa + birthday", atmosphere_match: { music_feel: "driving", bpm: 120 } },
  places: [{ name: "Villa Paros", media: ["m1", "m99"] }, { name: "Ghost", media: ["m99"] }],
  events: [{ name: "Birthday", type: "emotional_peak", media: ["m2"], place_on: "drop" }],
  crowd_favorites: [],
  captions: [{ media: "m3", text: "it was perfect", role: "send_off" }, { media: "m99", text: "ghost" }],
  motifs_jokes: ["the feast"],
};

// Grounded: reaction-ranked favourites + many exact captions.
const grounded: StoryBrief = {
  trip: { destination: "Your Trip", group: "crew", window: { start: "2026-04-24", end: "2026-06-13" },
    vibe: "warm", atmosphere_match: { music_feel: "driving", bpm: 120 } },
  media: [{ id: "m1", type: "image" }, { id: "m2", type: "image" }, { id: "m3", type: "image" }],
  places: [{ name: "Day 1", media: ["m1", "m2", "m3"] }],
  events: [{ name: "moment", type: "emotional_peak", media: ["m1"], place_on: "drop" }],
  crowd_favorites: [{ media: "m1", reactions: 9, must_include: true }],
  captions: [
    { media: "m1", text: "wow", sender: "B", reacted_to: true, matchedBy: "proximity" },
    { media: "m2", text: "love", sender: "C", reacted_to: true, matchedBy: "proximity" },
  ],
};

describe("mergeBriefs — structure ⊕ grounded", () => {
  const merged = mergeBriefs(structure, grounded, timeline());

  it("takes the trip window/destination/vibe from the model", () => {
    expect(merged.trip.destination).toBe("Paros, Greece");
    expect(merged.trip.window).toEqual({ start: "2026-06-02", end: "2026-06-09" });
  });

  it("takes named places + the birthday drop from the model, filtering hallucinated ids", () => {
    expect(merged.places.map((p) => p.name)).toContain("Villa Paros");
    expect(merged.places.find((p) => p.name === "Ghost")).toBeUndefined(); // all-invalid place dropped
    expect(merged.places.flatMap((p) => p.media)).not.toContain("m99");
    const drop = merged.events.find((e) => e.place_on === "drop")!;
    expect(drop.name).toBe("Birthday");
    expect(drop.media).toEqual(["m2"]);
  });

  it("keeps the deterministic reaction-ranked favourites + exact captions", () => {
    expect(merged.crowd_favorites).toEqual([{ media: "m1", reactions: 9, must_include: true }]);
    const m1 = merged.captions.find((c) => c.media === "m1")!;
    expect(m1.matchedBy).toBe("proximity"); // grounded caption wins, not overwritten
    expect(m1.sender).toBe("B");
  });

  it("never injects model-authored captions — real messages only (any language)", () => {
    // m3 exists only in the model brief (no real chat message) → must NOT be added; a model-written
    // line would be invented/translated text (e.g. English over a Hebrew chat).
    expect(merged.captions.find((c) => c.media === "m3")).toBeUndefined();
    expect(merged.captions.find((c) => c.media === "m99")).toBeUndefined(); // hallucinated id filtered
    expect(merged.captions.find((c) => c.media === "m1")).toBeDefined();    // real grounded caption kept
  });

  it("uses the model's motifs", () => {
    expect(merged.motifs_jokes).toEqual(["the feast"]);
  });

  it("attaches the nearest voice-worth video to the drop (nat-sound) when it has none", () => {
    const tl = timeline(); // includes v1 (video) at 15:00
    const g: StoryBrief = { ...grounded, media: [...grounded.media!, { id: "v1", type: "video", voice_worth_sounding: true }] };
    const s: StoryBrief = { ...structure, events: [{ name: "Birthday", type: "emotional_peak", media: ["m2"], place_on: "drop" }] };
    const drop = mergeBriefs(s, g, tl).events.find((e) => e.place_on === "drop")!;
    expect(drop.audio?.mediaId).toBe("v1"); // birthday-video singing rides the photo drop
  });
});

describe("HybridBriefProvider", () => {
  it("runs both providers and merges (name = hybrid)", async () => {
    const stub = (b: StoryBrief): BriefProvider => ({ name: "x", generate: async () => b });
    const provider = new HybridBriefProvider({ structure: stub(structure), grounded: stub(grounded) });
    expect(provider.name).toBe("hybrid");
    const out = await provider.generate(timeline(), { replyCounts: new Map() });
    expect(out.trip.window.start).toBe("2026-06-02");        // model structure
    expect(out.crowd_favorites[0].media).toBe("m1");          // grounded data
  });
});
