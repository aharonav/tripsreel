import { describe, it, expect } from "vitest";
import { musicVolumeAt, endFadeMultiplier, NatWindow, DUCK_RAMP_FRAMES } from "./audiomix";

describe("musicVolumeAt — ducking the music bed under nat-sound", () => {
  const win: NatWindow[] = [{ start: 100, end: 200, duckTo: 0.2 }];

  it("is full volume with no nat-sound windows", () => {
    expect(musicVolumeAt(50, [])).toBe(1);
  });

  it("is full volume well before and after the window", () => {
    expect(musicVolumeAt(50, win)).toBe(1);
    expect(musicVolumeAt(250, win)).toBe(1);
  });

  it("ducks to duckTo deep inside the window", () => {
    expect(musicVolumeAt(150, win)).toBeCloseTo(0.2, 5);
  });

  it("ramps down on the leading edge and up on the trailing edge", () => {
    const mid = musicVolumeAt(100 + DUCK_RAMP_FRAMES / 2, win);
    expect(mid).toBeGreaterThan(0.2);
    expect(mid).toBeLessThan(1);
    const out = musicVolumeAt(200 - DUCK_RAMP_FRAMES / 2, win);
    expect(out).toBeGreaterThan(0.2);
    expect(out).toBeLessThan(1);
  });

  it("takes the most-ducked volume where windows overlap", () => {
    const two: NatWindow[] = [
      { start: 100, end: 200, duckTo: 0.5 },
      { start: 150, end: 250, duckTo: 0.1 },
    ];
    expect(musicVolumeAt(175, two)).toBeCloseTo(0.1, 5);
  });

  it("never returns a volume outside [duckTo, 1]", () => {
    for (let f = 80; f < 220; f++) {
      const v = musicVolumeAt(f, win);
      expect(v).toBeGreaterThanOrEqual(0.2 - 1e-9);
      expect(v).toBeLessThanOrEqual(1 + 1e-9);
    }
  });
});

describe("endFadeMultiplier — music resolves at the out-point", () => {
  it("is full volume before the fade window", () => {
    expect(endFadeMultiplier(100, 300, 45)).toBe(1);
    expect(endFadeMultiplier(255, 300, 45)).toBe(1); // exactly at fade start
  });
  it("ramps to 0 across the last fadeFrames", () => {
    expect(endFadeMultiplier(300 - 45 / 2, 300, 45)).toBeCloseTo(0.5, 5);
    expect(endFadeMultiplier(300, 300, 45)).toBe(0);
  });
  it("no fade when fadeFrames is 0", () => {
    expect(endFadeMultiplier(299, 300, 0)).toBe(1);
  });
});
