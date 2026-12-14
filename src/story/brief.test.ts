import { describe, it, expect } from "vitest";
import { loadStoryBrief } from "./brief";

const minimal = {
  trip: {
    destination: "Lisbon, Portugal",
    group: "crew",
    window: { start: "2026-05-01", end: "2026-05-07" },
    vibe: "warm",
    atmosphere_match: { music_feel: "driving", bpm: 120 },
  },
  places: [{ name: "arrival", media: ["m1", "m2"] }],
  events: [{ name: "party", type: "emotional_peak", media: ["m9"], place_on: "drop" }],
  crowd_favorites: [{ media: "m2", reactions: 5, must_include: true }],
  captions: [{ media: "m1", text: "here we go", sender: "Ana", reacted_to: true }],
};

describe("loadStoryBrief", () => {
  it("accepts a well-formed brief", () => {
    const b = loadStoryBrief(minimal);
    expect(b.trip.destination).toBe("Lisbon, Portugal");
    expect(b.places).toHaveLength(1);
  });

  it("requires a trip window", () => {
    const bad = { ...minimal, trip: { ...minimal.trip, window: { start: "", end: "" } } };
    expect(() => loadStoryBrief(bad)).toThrow(/window/i);
  });

  it("rejects an invalid event type", () => {
    const bad = { ...minimal, events: [{ name: "x", type: "vibe", media: ["m9"] }] };
    expect(() => loadStoryBrief(bad)).toThrow(/invalid type/i);
  });

  it("rejects an invalid event place_on", () => {
    const bad = { ...minimal, events: [{ name: "x", type: "moment", media: ["m9"], place_on: "intro" }] };
    expect(() => loadStoryBrief(bad)).toThrow(/place_on/i);
  });

  it("rejects a brief with no source media anywhere", () => {
    const bad = { ...minimal, places: [{ name: "x", media: [] }], events: [], crowd_favorites: [] };
    expect(() => loadStoryBrief(bad)).toThrow(/no media/i);
  });

  it("ignores extra keys like _comment", () => {
    expect(() => loadStoryBrief({ ...minimal, _comment: "hi" })).not.toThrow();
  });

  it("accepts an optional media catalog", () => {
    const b = loadStoryBrief({
      ...minimal,
      media: [{ id: "m1", type: "video", durationSec: 8, voice_worth_sounding: true }],
    });
    expect(b.media?.[0].type).toBe("video");
  });

  it("rejects an invalid media type", () => {
    const bad = { ...minimal, media: [{ id: "m1", type: "gif" }] };
    expect(() => loadStoryBrief(bad)).toThrow(/media\[0\] invalid type/i);
  });

  it("rejects an invalid caption matchedBy", () => {
    const bad = { ...minimal, captions: [{ media: "m1", text: "hi", matchedBy: "telepathy" }] };
    expect(() => loadStoryBrief(bad)).toThrow(/matchedBy/i);
  });
});
