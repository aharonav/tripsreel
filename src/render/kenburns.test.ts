import { describe, it, expect } from "vitest";
import { kenBurnsTransform, coversFrame, zoomFocusBox, PAN_MIN_SCALE , sweepFor, sweepBox } from "./kenburns";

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

// NO BLACK EDGES, EVER. The old pan (scale 1.08, 60px travel) exposed ~22px of background down one
// side, because the translate happens inside the scale: 1.08×60 = 64.8px of travel against only
// (1.08−1)×1080/2 = 43.2px of overhang. Assert the invariant across the whole move, not just its end.
describe("the photo always covers the frame", () => {
  const KINDS = ["zoom_in", "zoom_out", "pan_left", "pan_right", "still"] as const;

  it("holds for every move at every point in its progress", () => {
    for (const kind of KINDS) {
      for (let i = 0; i <= 20; i++) {
        const p = i / 20;
        const t = kenBurnsTransform(kind, p);
        expect(coversFrame(t), `${kind} @ p=${p} (scale ${t.scale}, x ${t.x})`).toBe(true);
      }
    }
  });

  it("would have caught the shipped bug", () => {
    expect(coversFrame({ scale: 1.08, x: -60, y: 0 })).toBe(false);   // what we were rendering
    expect(coversFrame({ scale: PAN_MIN_SCALE, x: -60, y: 0 })).toBe(true);
  });

  it("pans far enough to still read as movement", () => {
    // The fix must not quietly become "no pan at all" — the travel is what makes a still photo live.
    expect(Math.abs(kenBurnsTransform("pan_left", 1).x)).toBeGreaterThanOrEqual(50);
  });
});

// TAP-TO-FOCUS: centers a chosen point of the SOURCE photo at its real (non-9:16) size — this is
// the feature that lets someone zoom in on a subject that's small in the frame. Verified once
// against a real photo, not just algebra: a kitesurfer at normalized (0.40, 0.60) on a 900×1600
// shot, magnified ~2.2x and rendered with ImageMagick using these exact numbers, came out sharp
// and centered (see the conversation this shipped from — same crop box, same result).
describe("zoomFocusBox", () => {
  const FW = 1080, FH = 1920;

  it("at zoom 1, an exactly-9:16 image needs no crop at all — it just fills the frame", () => {
    const box = zoomFocusBox(0.5, 0.5, 900, 1600, 1, FW, FH);
    expect(box.width).toBeCloseTo(FW, 6);
    expect(box.height).toBeCloseTo(FH, 6);
    expect(box.left).toBeCloseTo(0, 6);
    expect(box.top).toBeCloseTo(0, 6);
  });

  it("the chosen point lands at frame-center, for a spread of images and focus points", () => {
    const cases: [number, number, number, number, number][] = [
      [0.40, 0.60, 900, 1600, 2.2],    // the actual kitesurfer shot this feature shipped for
      [0.58, 0.76, 900, 1600, 2.5],    // the extreme "tiny dot" case, verified separately by eye
      [0.3, 0.7, 1600, 900, 1.8],      // a landscape source into the portrait frame
      [0.5, 0.5, 1080, 1920, 3],       // dead center, heavy zoom
    ];
    for (const [fx, fy, iw, ih, zoom] of cases) {
      const box = zoomFocusBox(fx, fy, iw, ih, zoom, FW, FH);
      // Where does source point (fx,fy) land, in frame pixels, given this box?
      const screenX = box.left + fx * box.width;
      const screenY = box.top + fy * box.height;
      // Either it's dead center, or clamping kept it as close as the image's edge allows —
      // never further from center than an unclamped placement would have been.
      expect(Math.abs(screenX - FW / 2)).toBeLessThanOrEqual(Math.abs(box.left) + 1e-6);
      expect(Math.abs(screenY - FH / 2)).toBeLessThanOrEqual(Math.abs(box.top) + 1e-6);
    }
  });

  it("an UNCLAMPED point lands EXACTLY at center (enough zoom, comfortably off-corner)", () => {
    const box = zoomFocusBox(0.4, 0.6, 900, 1600, 2.2, FW, FH);
    const screenX = box.left + 0.4 * box.width;
    const screenY = box.top + 0.6 * box.height;
    expect(screenX).toBeCloseTo(FW / 2, 4);
    expect(screenY).toBeCloseTo(FH / 2, 4);
  });

  it("never asks for less than the whole image, and never exposes an edge", () => {
    const points = [0, 0.1, 0.3, 0.5, 0.7, 0.9, 1];
    const sizes: [number, number][] = [[900, 1600], [1600, 900], [1080, 1920], [4000, 3000], [300, 300]];
    for (const [iw, ih] of sizes) {
      for (const fx of points) for (const fy of points) for (const zoom of [1, 1.5, 2, 3]) {
        const box = zoomFocusBox(fx, fy, iw, ih, zoom, FW, FH);
        expect(box.width, `${iw}x${ih} @${zoom}`).toBeGreaterThanOrEqual(FW - 1e-6);
        expect(box.height, `${iw}x${ih} @${zoom}`).toBeGreaterThanOrEqual(FH - 1e-6);
        expect(box.left, `${iw}x${ih} (${fx},${fy}) @${zoom}`).toBeLessThanOrEqual(1e-6);
        expect(box.left).toBeGreaterThanOrEqual(FW - box.width - 1e-6);
        expect(box.top).toBeLessThanOrEqual(1e-6);
        expect(box.top).toBeGreaterThanOrEqual(FH - box.height - 1e-6);
      }
    }
  });

  it("a bigger zoom never REDUCES how close an off-center point gets to center", () => {
    for (const zoom of [1, 1.5, 2, 3, 5]) {
      const box = zoomFocusBox(0.15, 0.85, 900, 1600, zoom, FW, FH);
      const dist = Math.hypot(
        (box.left + 0.15 * box.width) - FW / 2,
        (box.top + 0.85 * box.height) - FH / 2,
      );
      // monotonic: compare against zoom=1's distance
      const base = zoomFocusBox(0.15, 0.85, 900, 1600, 1, FW, FH);
      const baseDist = Math.hypot((base.left + 0.15 * base.width) - FW / 2, (base.top + 0.85 * base.height) - FH / 2);
      expect(dist).toBeLessThanOrEqual(baseDist + 1e-6);
    }
  });
});

describe("sweepFor — pan across a group the 9:16 frame can't hold", () => {
  // A 4:3 landscape photo shows 42% of its width in a 9:16 frame.
  it("a line-up wider than the frame pans from the leftmost person to the rightmost", () => {
    const w = sweepFor([0.08, 0.92], 4000, 3000)!;
    expect(w).not.toBeNull();
    expect(w.from).toBeLessThan(0.35);   // starts on the left end
    expect(w.to).toBeGreaterThan(0.65);  // ends on the right end
  });

  it("a tight couple already in the crop does not pan", () => {
    expect(sweepFor([0.42, 0.58], 4000, 3000)).toBeNull();
  });

  it("a portrait photo with everyone inside its visible width does not pan", () => {
    expect(sweepFor([0.2, 0.8], 3000, 4000)).toBeNull();     // 3:4 shows 75% of its width
    expect(sweepFor([0.02, 0.98], 3000, 4000)).not.toBeNull(); // …but a wider spread still pans
  });

  it("never shows a black edge: the photo covers the frame at every point of the pan", () => {
    for (const [span, w, h] of [[[0, 1], 4000, 3000], [[0.05, 0.95], 1600, 900], [[0.1, 0.9], 4032, 1908]] as const) {
      const sw = sweepFor(span as [number, number], w, h)!;
      for (let i = 0; i <= 20; i++) {
        const cx = sw.from + (sw.to - sw.from) * (i / 20);
        const b = sweepBox(cx, w, h);
        expect(b.left).toBeLessThanOrEqual(0);
        expect(b.left + b.width).toBeGreaterThanOrEqual(1080 - 1e-6);
        expect(b.top).toBeLessThanOrEqual(0);
        expect(b.top + b.height).toBeGreaterThanOrEqual(1920 - 1e-6);
      }
    }
  });
});
