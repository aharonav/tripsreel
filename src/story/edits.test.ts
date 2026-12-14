import { describe, it, expect } from "vitest";
import { applyEdits, applyZoomFocus, buildSelectionGrid, SelectionEdits, ZOOM_FOCUS_LEVEL } from "./edits";
import { Curation } from "./provider";
import { Timeline } from "../ingest/timeline";
import { StoryEngine } from "./engine";

const curation: Curation = {
  title: "Paros 2026",
  template: "cinematic",
  music: "track.mp3",
  moments: [
    { mediaId: "m1", role: "hook", energy: "high" },
    { mediaId: "m2", role: "journey", energy: "warm", caption: { media: "m2", text: "beach" } },
    { mediaId: "m3", role: "journey", energy: "warm" },
    { mediaId: "m4", role: "peak", energy: "high", isDrop: true, mustInclude: true },
    { mediaId: "m5", role: "send_off", energy: "calm" },
  ],
};

describe("applyEdits", () => {
  it("excludes media from the cut", () => {
    const out = applyEdits(curation, { exclude: ["m3"] });
    expect(out.moments.map((m) => m.mediaId)).toEqual(["m1", "m2", "m4", "m5"]);
  });

  it("pins a new shot as a must-include journey moment", () => {
    const out = applyEdits(curation, { pin: ["m9"] });
    const m9 = out.moments.find((m) => m.mediaId === "m9")!;
    expect(m9.mustInclude).toBe(true);
    expect(m9.role).toBe("journey");
  });

  it("does not re-add an excluded id even if pinned", () => {
    const out = applyEdits(curation, { exclude: ["m2"], pin: ["m2"] });
    expect(out.moments.some((m) => m.mediaId === "m2")).toBe(false);
  });

  it("overrides and clears captions", () => {
    const out = applyEdits(curation, { captions: { m2: "sunset swim", m3: "added", m1: null } });
    expect(out.moments.find((m) => m.mediaId === "m2")!.caption!.text).toBe("sunset swim");
    expect(out.moments.find((m) => m.mediaId === "m3")!.caption!.text).toBe("added");
    expect(out.moments.find((m) => m.mediaId === "m1")!.caption).toBeUndefined();
  });

  it("reorders journey shots but keeps hook first and drop/send-off last", () => {
    const out = applyEdits(curation, { order: ["m3", "m2"] });
    expect(out.moments.map((m) => m.mediaId)).toEqual(["m1", "m3", "m2", "m4", "m5"]);
  });

  it("re-picks a drop when the original climax is excluded", () => {
    const out = applyEdits(curation, { exclude: ["m4"] }); // m4 was the isDrop
    const drops = out.moments.filter((m) => m.isDrop);
    expect(drops).toHaveLength(1);
    expect(drops[0].mediaId).not.toBe("m4");
    expect(drops[0].role).toBe("peak"); // promoted into the climax slot
  });

  it("keeps the original drop when it is not excluded", () => {
    const out = applyEdits(curation, { exclude: ["m3"] });
    expect(out.moments.filter((m) => m.isDrop).map((m) => m.mediaId)).toEqual(["m4"]);
  });

  it("is pure — does not mutate the input curation", () => {
    const before = JSON.stringify(curation);
    applyEdits(curation, { exclude: ["m1"], captions: { m2: "x" } });
    expect(JSON.stringify(curation)).toBe(before);
  });
});

describe("StoryEngine.replan", () => {
  it("re-flows to a valid EditPlan honoring exclusions, preserving the drop", () => {
    const plan = new StoryEngine().replan(curation, { exclude: ["m3"] });
    expect(plan.moments.some((m) => m.mediaId === "m3")).toBe(false);
    expect(plan.moments.some((m) => m.transition === "boom")).toBe(true); // drop survives
  });

  it("still lands a boom even when the user excludes the drop shot", () => {
    const plan = new StoryEngine().replan(curation, { exclude: ["m4"] });
    expect(plan.moments.some((m) => m.mediaId === "m4")).toBe(false);
    expect(plan.moments.some((m) => m.transition === "boom")).toBe(true); // re-picked drop
  });
});

describe("buildSelectionGrid", () => {
  const timeline = {
    media: [
      { id: "m1", file: "a.jpg", timestamp: "2026-06-02T10:00:00", included: true },
      { id: "m2", file: "b.jpg", timestamp: "2026-06-03T10:00:00", included: true },
      { id: "m4", file: "d.jpg", timestamp: "2026-06-05T10:00:00", included: true },
      { id: "m5", file: "e.jpg", timestamp: "2026-06-09T10:00:00", included: true },
      { id: "mx", file: "blur.jpg", timestamp: "2026-06-04T10:00:00", included: false, dropReason: "blurry" },
    ],
  } as unknown as Timeline;

  it("marks included / must-include / greyed for every media item", () => {
    const grid = buildSelectionGrid(timeline, curation);
    expect(grid).toHaveLength(5);
    const byId = Object.fromEntries(grid.map((g) => [g.mediaId, g]));
    expect(byId.m1.included).toBe(true);
    expect(byId.m4.mustInclude).toBe(true);
    expect(byId.mx.greyed).toBe(true);
    expect(byId.mx.dropReason).toBe("blurry");
    expect(byId.mx.included).toBe(false);
    expect(byId.m2.caption).toBe("beach");
  });
});

// TAP-TO-FOCUS: `SelectionEdits.zoom_focus` is read DIRECTLY off the JSON the Python API writes to
// edits.json — no translation layer, unlike a normal TS field. A first version spelled the field
// `zoomFocus` the way this file's OWN TypeScript would normally name it, and the mismatch was
// silent: `edits.zoomFocus` was just `undefined` forever, so `applyZoomFocus` never ran, but
// nothing threw — the point reached the database, the grid showed it as saved, and the render
// never had it. This test parses a REAL Python-shaped payload (snake_case, exactly as the API
// writes it) to catch that class of bug — a `zoomFocus` typo here would silently pass every OTHER
// test in this file, because they all construct the object as a TS literal, never round-trip it
// through JSON the way the CLI actually receives it.
describe("applyZoomFocus", () => {
  const timeline = { media: [{ id: "m2", width: 900, height: 1600 }, { id: "m3", width: 1600, height: 900 }] };

  it("reads zoom_focus from a Python-shaped (snake_case) edits.json payload", () => {
    const edits: SelectionEdits = JSON.parse('{"pin":["m2"],"zoom_focus":{"m2":{"x":0.4,"y":0.6}}}');
    const moments = applyEdits(curation, edits).moments;
    const out = applyZoomFocus(moments, edits.zoom_focus, timeline);
    const m2 = out.find((m) => m.mediaId === "m2");
    expect(m2?.zoomFocus).toEqual({ x: 0.4, y: 0.6, imgW: 900, imgH: 1600, zoom: ZOOM_FOCUS_LEVEL });
  });

  it("leaves moments with no focus point untouched", () => {
    const out = applyZoomFocus(curation.moments, { m2: { x: 0.4, y: 0.6 } }, timeline);
    expect(out.find((m) => m.mediaId === "m3")?.zoomFocus).toBeUndefined();
  });

  it("is a no-op when nothing is set", () => {
    expect(applyZoomFocus(curation.moments, undefined, timeline)).toBe(curation.moments);
    expect(applyZoomFocus(curation.moments, {}, timeline)).toBe(curation.moments);
  });

  it("skips a focus point whose media has no known width/height, rather than baking in NaN", () => {
    const out = applyZoomFocus(curation.moments, { m1: { x: 0.5, y: 0.5 } }, timeline);   // m1 not in timeline
    expect(out.find((m) => m.mediaId === "m1")?.zoomFocus).toBeUndefined();
  });
});
