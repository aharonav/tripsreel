import { describe, it, expect } from "vitest";
import { kenBurnsTransform } from "./kenburns";

describe("kenBurnsTransform", () => {
  it("zoom_in grows scale from 1.0 to ~1.12", () => {
    expect(kenBurnsTransform("zoom_in", 0).scale).toBeCloseTo(1.0, 2);
    expect(kenBurnsTransform("zoom_in", 1).scale).toBeCloseTo(1.12, 2);
  });
  it("still never moves or scales", () => {
    const a = kenBurnsTransform("still", 0), b = kenBurnsTransform("still", 1);
    expect(a).toEqual(b);
    expect(b).toEqual({ scale: 1, x: 0, y: 0 });
  });
  it("pan_left moves x negative over progress", () => {
    expect(kenBurnsTransform("pan_left", 1).x).toBeLessThan(0);
  });
});
