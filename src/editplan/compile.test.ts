import { describe, it, expect } from "vitest";
import { compileEditPlan } from "./compile";
import { EditPlan } from "./types";

const plan: EditPlan = {
  title: "t", fps: 30, width: 1080, height: 1920, music: "track.mp3",
  moments: [
    { mediaId: "m1", role: "hook", energy: "high", kenBurns: "zoom_in", transition: "hard_cut" },
    { mediaId: "m2", role: "journey", energy: "warm", kenBurns: "pan_left", transition: "fade" },
    { mediaId: "m3", role: "peak", energy: "calm", kenBurns: "still", transition: "fade", snapToBeat: true,
      caption: { text: "best day", style: "fade" } },
  ],
};
const beats = Array.from({ length: 30 }, (_, i) => i * 0.5); // 0,0.5,1,...

describe("compileEditPlan", () => {
  it("clamps the hook to 1.2s (36 frames)", () => {
    const f = compileEditPlan(plan, beats);
    expect(f.segments[0].durationFrames).toBe(36);
  });
  it("gives the peak at least 4.5s (135 frames)", () => {
    const f = compileEditPlan(plan, beats);
    expect(f.segments[2].durationFrames).toBeGreaterThanOrEqual(135);
  });
  it("snaps the snapToBeat segment's start onto a beat frame", () => {
    const f = compileEditPlan(plan, beats);
    // beats are every 0.5s = every 15 frames; start must be a multiple of 15
    expect(f.segments[2].startFrame % 15).toBe(0);
  });
  it("totalFrames equals the end of the last segment", () => {
    const f = compileEditPlan(plan, beats);
    const last = f.segments[f.segments.length - 1];
    expect(f.totalFrames).toBe(last.startFrame + last.durationFrames);
  });
});
