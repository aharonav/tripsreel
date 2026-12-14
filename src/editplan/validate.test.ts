import { describe, it, expect } from "vitest";
import { validateEditPlan, pruneToMediaMap } from "./validate";

const valid = {
  title: "Barcelona 2026", fps: 30, width: 1080, height: 1920, music: "track.mp3",
  moments: [
    { mediaId: "m1", role: "hook", energy: "high", kenBurns: "zoom_in", transition: "hard_cut" },
    { mediaId: "m2", role: "peak", energy: "calm", kenBurns: "still", transition: "fade",
      caption: { text: "best day", style: "fade" }, snapToBeat: true },
  ],
};

describe("validateEditPlan", () => {
  it("accepts a well-formed plan", () => {
    const plan = validateEditPlan(valid);
    expect(plan.moments).toHaveLength(2);
    expect(plan.moments[1].caption?.text).toBe("best day");
  });
  it("rejects a plan with no moments", () => {
    expect(() => validateEditPlan({ ...valid, moments: [] })).toThrow(/at least one moment/i);
  });
  it("rejects an unknown kenBurns value", () => {
    const bad = { ...valid, moments: [{ ...valid.moments[0], kenBurns: "spin" }] };
    expect(() => validateEditPlan(bad)).toThrow(/kenBurns/i);
  });
});

// A SHOT MUST RESOLVE TO A FILE, not merely carry a mediaId. This is the check that was missing on
// 2026-09-23: the picker pinned `staged:<filename>` placeholders for photos ingest hadn't merged
// yet, every shape check passed, and Remotion died on `undefined.startsWith(...)` two minutes into
// the render — the user saw "unexpected error" and lost the reel.
describe("a plan is only valid against media that exists", () => {
  const map = { m1: "media/a.jpg", m2: "media/b.jpg" };

  it("passes when every shot resolves", () => {
    expect(() => validateEditPlan(valid, map)).not.toThrow();
  });

  it("REJECTS a shot whose media is not in the map, and names it", () => {
    const bad = { ...valid, moments: [...valid.moments, { ...valid.moments[0], mediaId: "staged:new.jpg" }] };
    expect(() => validateEditPlan(bad, map)).toThrow(/staged:new\.jpg/);
  });

  it("still validates shape when no map is supplied (the old contract)", () => {
    expect(() => validateEditPlan(valid)).not.toThrow();
  });

  it("prunes the dead shots and keeps the rest", () => {
    const bad = { ...valid, moments: [...valid.moments, { ...valid.moments[0], mediaId: "ghost" }] };
    const out = pruneToMediaMap(bad as never, map);
    expect(out.moments.map((m) => m.mediaId)).toEqual(["m1", "m2"]);
    expect(() => validateEditPlan(out, map)).not.toThrow();   // nothing dead survives a prune
  });

  it("refuses to hand back an empty film", () => {
    const allDead = { ...valid, moments: [{ ...valid.moments[0], mediaId: "ghost" }] };
    expect(() => pruneToMediaMap(allDead as never, map)).toThrow(/nothing to render/i);
  });

  // natSound.mediaId is OPTIONAL — omitted means "this video moment's own embedded audio", which
  // resolves through the moment and not the map. Treating that as dead would silence real audio.
  it("leaves natSound alone when it names no id of its own", () => {
    const withOwnAudio = { ...valid, moments: [{ ...valid.moments[0], natSound: { gain: 0.8 } }] };
    expect(() => validateEditPlan(withOwnAudio, map)).not.toThrow();
    expect(pruneToMediaMap(withOwnAudio as never, map).moments[0].natSound).toEqual({ gain: 0.8 });
  });

  it("but rejects a natSound that names media the map lacks", () => {
    const bad = { ...valid, moments: [{ ...valid.moments[0], natSound: { mediaId: "gone" } }] };
    expect(() => validateEditPlan(bad, map)).toThrow(/natSound/);
  });
});
