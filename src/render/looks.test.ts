import { describe, it, expect } from "vitest";
import { LOOKS, lookFor } from "./looks";

describe("template looks", () => {
  it("defines a distinct look per template", () => {
    expect(Object.keys(LOOKS).sort()).toEqual(["cinematic", "fun", "nostalgic"]);
    const grades = Object.values(LOOKS).map((l) => l.grade);
    expect(new Set(grades).size).toBe(3); // all three grades differ
  });

  it("each look has sane ranges", () => {
    for (const l of Object.values(LOOKS)) {
      expect(l.gradeOpacity).toBeGreaterThan(0);
      expect(l.gradeOpacity).toBeLessThanOrEqual(1);
      expect(l.vignette).toBeGreaterThanOrEqual(0);
      expect(l.vignette).toBeLessThanOrEqual(1);
      expect(l.accent).toMatch(/^#/);
    }
  });

  it("defaults to cinematic", () => {
    expect(lookFor(undefined)).toBe(LOOKS.cinematic);
    expect(lookFor("nostalgic")).toBe(LOOKS.nostalgic);
  });
});
