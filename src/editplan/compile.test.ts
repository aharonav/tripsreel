import { describe, it, expect } from "vitest";
import { compileEditPlan } from "./compile";
import { EditPlan } from "./types";

// beats every 0.5s; at 30fps that is 15 frames per beat.
const beats = Array.from({ length: 40 }, (_, i) => i * 0.5); // 0,0.5,1,...

const plan: EditPlan = {
  title: "t", fps: 30, width: 1080, height: 1920, music: "track.mp3",
  moments: [
    { mediaId: "m1", role: "hook", energy: "high", kenBurns: "zoom_in", transition: "hard_cut" },     // 3 beats
    { mediaId: "m2", role: "journey", energy: "high", kenBurns: "pan_left", transition: "hard_cut" },  // 2 beats
    { mediaId: "m3", role: "journey", energy: "rapid", kenBurns: "zoom_in", transition: "hard_cut" },  // 1 beat
    { mediaId: "m4", role: "journey", energy: "calm", kenBurns: "still", transition: "fade" },         // 3 beats
    { mediaId: "m5", role: "peak", energy: "calm", kenBurns: "zoom_in", transition: "fade",            // 6 beats
      caption: { text: "best day", style: "fade" } },
  ],
};

describe("compileEditPlan (beat-count durations)", () => {
  it("hook consumes 3 beats (45 frames)", () => {
    expect(compileEditPlan(plan, beats).segments[0].durationFrames).toBe(45);
  });
  it("high energy = 2 beats (30 frames)", () => {
    expect(compileEditPlan(plan, beats).segments[1].durationFrames).toBe(30);
  });
  it("rapid energy = 1 beat (15 frames)", () => {
    expect(compileEditPlan(plan, beats).segments[2].durationFrames).toBe(15);
  });
  it("calm energy = 3 beats (45 frames)", () => {
    expect(compileEditPlan(plan, beats).segments[3].durationFrames).toBe(45);
  });
  it("peak consumes 6 beats (90 frames)", () => {
    expect(compileEditPlan(plan, beats).segments[4].durationFrames).toBe(90);
  });
  it("EVERY cut lands on a beat frame (multiple of 15)", () => {
    const f = compileEditPlan(plan, beats);
    for (const s of f.segments) {
      expect(s.startFrame % 15).toBe(0);
      expect((s.startFrame + s.durationFrames) % 15).toBe(0);
    }
  });
  it("lays segments back-to-back with no gaps or overlaps", () => {
    const f = compileEditPlan(plan, beats);
    for (let i = 1; i < f.segments.length; i++) {
      expect(f.segments[i].startFrame).toBe(
        f.segments[i - 1].startFrame + f.segments[i - 1].durationFrames
      );
    }
  });
  it("totalFrames equals the end of the last segment (315)", () => {
    const f = compileEditPlan(plan, beats);
    const last = f.segments[f.segments.length - 1];
    expect(f.totalFrames).toBe(last.startFrame + last.durationFrames);
    expect(f.totalFrames).toBe(225);
  });
  it("throws when given fewer than 2 beats", () => {
    expect(() => compileEditPlan(plan, [0])).toThrow(/at least 2 beats/i);
  });

  it("flags a boom segment when transition is 'boom'", () => {
    const boomPlan: EditPlan = {
      ...plan,
      moments: [
        { mediaId: "a", role: "journey", energy: "high", kenBurns: "zoom_in", transition: "hard_cut" },
        { mediaId: "b", role: "peak", energy: "calm", kenBurns: "zoom_in", transition: "boom" },
      ],
    };
    const f = compileEditPlan(boomPlan, beats);
    expect(f.segments[0].boom).toBe(false);
    expect(f.segments[1].boom).toBe(true);
  });

  it("carries the opener title as an overlay (NOT a prepended card) so the hook plays from frame 1", () => {
    const titled: EditPlan = { ...plan, openTitle: { title: "Paros 2026" } };
    const f = compileEditPlan(titled, beats);
    expect(f.openTitle).toEqual({ title: "Paros 2026" });     // on the film, rendered as an overlay
    expect(f.segments[0].mediaId).toBe(plan.moments[0].mediaId); // first shot is the hook, not a card
    expect(f.segments.length).toBe(plan.moments.length);        // no extra segment
  });

  it("appends an end-title segment (no media) when endTitle is set", () => {
    const titled: EditPlan = { ...plan, endTitle: { title: "Paros 2026", subtitle: "June" } };
    const f = compileEditPlan(titled, beats);
    const last = f.segments[f.segments.length - 1];
    expect(last.title).toEqual({ title: "Paros 2026", subtitle: "June" });
    expect(last.mediaId).toBe("");
    expect(f.segments.length).toBe(plan.moments.length + 1);
    expect(f.totalFrames).toBe(last.startFrame + last.durationFrames);
  });
});

describe("wide group photos pan end to end (sweep)", () => {
  const withGroup = (extra: Partial<EditPlan["moments"][number]>): EditPlan => ({
    ...plan,
    moments: plan.moments.map((m, i) => (i === 1 ? { ...m, faceSpan: [0.05, 0.95], imgW: 4000, imgH: 3000, ...extra } : m)),
  });

  it("a line-up wider than the frame gets a sweep", () => {
    const seg = compileEditPlan(withGroup({}), beats).segments[1];
    expect(seg.sweep).toMatchObject({ imgW: 4000, imgH: 3000 });
    expect(seg.sweep!.from).toBeLessThan(seg.sweep!.to);
  });

  it("the user's own tap-to-focus wins over the sweep", () => {
    const seg = compileEditPlan(withGroup({ zoomFocus: { x: 0.3, y: 0.5, imgW: 4000, imgH: 3000, zoom: 2 } }), beats).segments[1];
    expect(seg.sweep).toBeUndefined();
  });

  it("no face data → no sweep (the old face-centred crop applies)", () => {
    expect(compileEditPlan(plan, beats).segments.every((s) => !s.sweep)).toBe(true);
  });
});
