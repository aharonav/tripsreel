import { describe, it, expect } from "vitest";
import { loadBeatMap, nearestBeat } from "./beatmap";

describe("loadBeatMap", () => {
  it("loads ascending beats", () => {
    const bm = loadBeatMap({ durationSec: 4, beats: [0, 0.5, 1, 1.5] });
    expect(bm.beats).toHaveLength(4);
  });
  it("rejects non-ascending beats", () => {
    expect(() => loadBeatMap({ durationSec: 4, beats: [0, 1, 0.5] })).toThrow(/ascending/i);
  });
});
describe("nearestBeat", () => {
  it("snaps to the closest beat", () => {
    expect(nearestBeat([0, 0.5, 1, 1.5], 1.1)).toBe(1);
    expect(nearestBeat([0, 0.5, 1, 1.5], 1.3)).toBe(1.5);
  });
});
