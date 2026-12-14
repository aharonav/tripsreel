import { describe, it, expect } from "vitest";
import { exifToIso, blurScoreFromVariance, voiceWorthFromLoudness, captureDateFromFilename } from "./extract";

describe("exifToIso", () => {
  it("formats a Date to naive ISO (local wall-clock, no tz shift)", () => {
    const d = new Date(2026, 5, 3, 14, 23, 11); // local 2026-06-03 14:23:11
    expect(exifToIso(d)).toBe("2026-06-03T14:23:11");
  });
  it("returns undefined for missing/invalid", () => {
    expect(exifToIso(undefined)).toBeUndefined();
    expect(exifToIso(null)).toBeUndefined();
    expect(exifToIso("not a date")).toBeUndefined();
  });
});

describe("blurScoreFromVariance", () => {
  it("maps low variance (blurry) toward 0 and high (sharp) toward 1", () => {
    expect(blurScoreFromVariance(0)).toBe(0);
    expect(blurScoreFromVariance(60)).toBeCloseTo(0.1, 5);   // below the 0.15 gate → dropped
    expect(blurScoreFromVariance(600)).toBe(1);
    expect(blurScoreFromVariance(5000)).toBe(1);             // clamped
  });
});

describe("captureDateFromFilename", () => {
  it("parses camera filenames to the true capture time", () => {
    expect(captureDateFromFilename("IMG_20260605_143022.jpg")).toBe("2026-06-05T14:30:22");
    expect(captureDateFromFilename("PXL_20260605_090000123.jpg")).toBe("2026-06-05T09:00:00");
    expect(captureDateFromFilename("20260605_143022.mp4")).toBe("2026-06-05T14:30:22");
    expect(captureDateFromFilename("IMG_20260605.jpg")).toBe("2026-06-05T12:00:00"); // date only → noon
  });
  it("ignores WhatsApp send-date filenames (not capture time)", () => {
    expect(captureDateFromFilename("IMG-20260605-WA0037.jpg")).toBeUndefined();
  });
  it("returns undefined when there's no date", () => {
    expect(captureDateFromFilename("photo.jpg")).toBeUndefined();
  });
});

describe("voiceWorthFromLoudness", () => {
  it("true for sustained, audible, sane-length audio", () => {
    expect(voiceWorthFromLoudness(-20, 8)).toBe(true);   // the birthday song
  });
  it("false for near-silent, too-short, or too-long", () => {
    expect(voiceWorthFromLoudness(-45, 8)).toBe(false);  // too quiet
    expect(voiceWorthFromLoudness(-15, 1)).toBe(false);  // too short
    expect(voiceWorthFromLoudness(-15, 600)).toBe(false); // too long
    expect(voiceWorthFromLoudness(undefined, 8)).toBe(false);
  });
});

describe("extractMedia — EXIF orientation", () => {
  it("reports a sideways-stored portrait photo's displayed (portrait) dimensions", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const sharp = (await import("sharp")).default;
    const { extractMedia } = await import("./extract");
    const dir = mkdtempSync(join(tmpdir(), "extract-"));
    await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 200, g: 120, b: 10 } } })
      .jpeg().withMetadata({ orientation: 6 }).toFile(join(dir, "IMG_20260801_101010.jpg"));
    const [m] = await extractMedia(dir);
    expect({ w: m.width, h: m.height }).toEqual({ w: 600, h: 800 });
  });
});
