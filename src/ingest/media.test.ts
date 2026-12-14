import { describe, it, expect } from "vitest";
import {
  mediaTypeForFile, isScreenshot, timestampFromFilename, resolvePlacement, gateItem, DEFAULT_GATE,
} from "./media";

describe("mediaTypeForFile", () => {
  it("classifies images, video and voice notes", () => {
    expect(mediaTypeForFile("IMG-1.jpg")).toBe("image");
    expect(mediaTypeForFile("a.HEIC")).toBe("image");
    expect(mediaTypeForFile("clip.mp4")).toBe("video");
    expect(mediaTypeForFile("note.opus")).toBe("audio");
    expect(mediaTypeForFile("doc.pdf")).toBeNull();
  });
});

describe("timestampFromFilename", () => {
  it("reads a date-only WhatsApp name (no time)", () => {
    expect(timestampFromFilename("IMG-20260603-WA0007.jpg")).toEqual({ iso: "2026-06-03T12:00:00", hasTime: false });
  });
  it("reads a full camera timestamp", () => {
    expect(timestampFromFilename("IMG_20260603_142311.jpg")).toEqual({ iso: "2026-06-03T14:23:11", hasTime: true });
    expect(timestampFromFilename("PXL_20260603_142311123.jpg")).toEqual({ iso: "2026-06-03T14:23:11", hasTime: true });
  });
  it("returns undefined when there's no date", () => {
    expect(timestampFromFilename("photo.jpg")).toBeUndefined();
  });
});

describe("resolvePlacement priority (EXIF > filename > message > mtime)", () => {
  it("prefers EXIF (camera-roll adds place best)", () => {
    const r = resolvePlacement({ exifTimestamp: "2026-06-03T15:00:00", filename: "IMG_20260603_120000.jpg", messageTimestamp: "2026-06-04T00:00:00" });
    expect(r).toEqual({ timestamp: "2026-06-03T15:00:00", placement: "exif" });
  });
  it("uses a filename WITH a time, but prefers message time over a date-only name", () => {
    expect(resolvePlacement({ filename: "IMG_20260603_142311.jpg" }).placement).toBe("filename");
    // date-only WhatsApp name + a message time → message wins (more precise intra-day)
    expect(resolvePlacement({ filename: "IMG-20260603-WA0007.jpg", messageTimestamp: "2026-06-03T14:00:00" }).placement).toBe("message");
    expect(resolvePlacement({ filename: "blah.jpg", messageTimestamp: "2026-06-03T14:00:00" }).placement).toBe("message");
  });
  it("is unplaced when nothing is readable", () => {
    expect(resolvePlacement({ filename: "blah.jpg" })).toEqual({ placement: "unknown" });
  });
});

describe("gateItem quality gate", () => {
  it("drops screenshots, duplicates, blurry and dark images", () => {
    const seen = new Set<string>();
    expect(gateItem("Screenshot_20260603.png", "image", undefined, {}, seen)).toBe("screenshot");
    expect(gateItem("a.jpg", "image", "h1", {}, seen)).toBeUndefined();
    expect(gateItem("b.jpg", "image", "h1", {}, seen)).toBe("duplicate");
    expect(gateItem("c.jpg", "image", "h2", { blurScore: 0.05 }, seen)).toBe("blurry");
    expect(gateItem("d.jpg", "image", "h3", { darkScore: 0.01 }, seen)).toBe("dark");
  });
  it("drops shaky / too-long video but keeps clean clips", () => {
    const seen = new Set<string>();
    expect(gateItem("v1.mp4", "video", "v1", { shakyScore: 0.95 }, seen)).toBe("shaky");
    expect(gateItem("v2.mp4", "video", "v2", { durationSec: 200 }, seen)).toBe("too_long");
    expect(gateItem("v3.mp4", "video", "v3", { durationSec: 10, shakyScore: 0.2 }, seen)).toBeUndefined();
  });
  it("never drops on an axis it cannot measure", () => {
    const seen = new Set<string>();
    expect(gateItem("e.jpg", "image", "h9", {}, seen, DEFAULT_GATE)).toBeUndefined();
  });
});
