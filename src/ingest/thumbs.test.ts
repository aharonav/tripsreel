import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { makeThumbnails } from "./thumbs";

describe("makeThumbnails", () => {
  it("downscales an image to a small jpg and skips audio", async () => {
    const dir = mkdtempSync(join(tmpdir(), "thumbs-"));
    const out = join(dir, "out");
    // a real 800x600 png + a dummy audio file
    await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 10, g: 120, b: 200 } } })
      .png().toFile(join(dir, "photo.png"));
    writeFileSync(join(dir, "voice.opus"), Buffer.from([0, 1, 2]));

    const done = await makeThumbnails(dir, out, [
      { id: "m1", file: "photo.png" },
      { id: "m2", file: "voice.opus" },
    ]);

    expect(done).toEqual(["m1"]);              // audio gets no thumb
    expect(existsSync(join(out, "m1.jpg"))).toBe(true);
    expect(statSync(join(out, "m1.jpg")).size).toBeGreaterThan(0);
    expect(existsSync(join(out, "m2.jpg"))).toBe(false);
    // downscaled to <= 320 on the long edge
    const meta = await sharp(join(out, "m1.jpg")).metadata();
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(320);
  });

  it("applies EXIF orientation — a phone's portrait shot stored sideways comes out upright", async () => {
    const dir = mkdtempSync(join(tmpdir(), "thumbs-"));
    const out = join(dir, "out");
    // Stored as 800x600 landscape pixels + orientation 6 ("rotate 90° CW") — exactly how phones save portrait photos.
    await sharp({ create: { width: 800, height: 600, channels: 3, background: { r: 200, g: 120, b: 10 } } })
      .jpeg().withMetadata({ orientation: 6 }).toFile(join(dir, "portrait.jpg"));

    await makeThumbnails(dir, out, [{ id: "p1", file: "portrait.jpg" }]);

    const meta = await sharp(join(out, "p1.jpg")).metadata();
    expect(meta.height).toBeGreaterThan(meta.width ?? 0);    // portrait, not sideways
    expect(meta.orientation ?? 1).toBe(1);                   // no leftover tag to double-rotate it
  });
});
