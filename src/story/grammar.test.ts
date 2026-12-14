import { describe, it, expect } from "vitest";
import {
  selectGrammar, pruneBeatSheet, tierForSeconds, ARCHETYPE_BEAT_SHEETS, LENGTH_TIERS,
} from "./grammar";
import { HeuristicArchetypeClassifier } from "./archetype";

describe("edit grammar — selection rules", () => {
  it("resolves a full grammar from a minimal selection", () => {
    const g = selectGrammar({ archetype: "celebration", lengthTier: 30, profile: "edm" });
    expect(g.archetype).toBe("celebration");
    expect(g.ordering).toBe("chronological");           // celebration → chronological
    expect(g.music.cadenceBySection.drop).toBe("on_beat_burst"); // edm drop
    expect(g.music.climaxPattern).toBe("ramp_hit");
    expect(g.music.outro).toBe("boundary_lock");
    expect(g.open).toBe("chat_message");                // celebration default open
    expect(g.end).toBe("group_hold");                   // 30s default end
  });

  it("a no-drop profile (lofi) yields a crescendo/none climax + decelerating outro", () => {
    const g = selectGrammar({ archetype: "mood", lengthTier: 60, profile: "lofi" });
    expect(g.music.climaxPattern).toBe("none");
    expect(g.music.outro).toBe("decelerate");
    expect(g.music.cadenceBySection.verse).toBe("phrase_hold");
  });

  it("prunes the beat sheet to the tier's slot budget, keeping the spine in order", () => {
    const full = ARCHETYPE_BEAT_SHEETS.travel;            // 6 slots
    const short = pruneBeatSheet(full, 15);               // budget 4
    expect(short.length).toBe(LENGTH_TIERS[15].slotBudget);
    expect(short.map((s) => s.role)).toContain("hook");   // spine kept
    expect(short.map((s) => s.role)).toContain("peak");
    // order preserved (hook before peak before any closer)
    expect(short.findIndex((s) => s.role === "hook")).toBeLessThan(short.findIndex((s) => s.role === "peak"));
  });

  it("90s keeps the whole sheet; 15s drops supporting slots first", () => {
    const long = selectGrammar({ archetype: "travel", lengthTier: 90, profile: "pop" });
    expect(long.beatSheet.length).toBe(ARCHETYPE_BEAT_SHEETS.travel.length);
    const short = selectGrammar({ archetype: "travel", lengthTier: 15, profile: "pop" });
    expect(short.beatSheet.length).toBe(4);
    expect(short.open).toBe("cold");                      // no title card under 30s
    expect(short.end).toBe("loop_back");                  // 15s drives replays
  });

  it("tierForSeconds snaps to the nearest tier", () => {
    expect(tierForSeconds(30)).toBe(30);
    expect(tierForSeconds(22)).toBe(15);
    expect(tierForSeconds(50)).toBe(60);
    expect(tierForSeconds(80)).toBe(90);
  });
});

describe("archetype heuristic classifier", () => {
  const base = { tripDays: 3, peopleCount: 4, mediaCount: 100, hasBirthday: false, hasClearPeak: true, captionCount: 10 };
  it("birthday keyword → celebration", async () => {
    const c = await new HeuristicArchetypeClassifier().classify({ ...base, hasBirthday: true });
    expect(c.archetype).toBe("celebration");
  });
  it("multi-day + destination → travel", async () => {
    const c = await new HeuristicArchetypeClassifier().classify({ ...base, destination: "Paros" });
    expect(c.archetype).toBe("travel");
    expect(c.ordering).toBe("chronological");
  });
  it("long span → review (thematic)", async () => {
    const c = await new HeuristicArchetypeClassifier().classify({ ...base, tripDays: 30, destination: "Europe" });
    expect(c.archetype).toBe("review");
    expect(c.ordering).toBe("thematic");
  });
  it("many people + sparse captions → crew", async () => {
    const c = await new HeuristicArchetypeClassifier().classify({ ...base, tripDays: 1, peopleCount: 10, captionCount: 2, hasClearPeak: false });
    expect(c.archetype).toBe("crew");
  });
});
