import { describe, it, expect } from "vitest";
import { validateEditPlan } from "./validate";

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
