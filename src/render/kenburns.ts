import { KenBurns } from "../editplan/types";

// THE PAN MUST NEVER OUTRUN THE ZOOM.
//
// The transform is `scale(S) translate(Xpx)`, and CSS applies translate INSIDE the scale — so the
// travel you actually see on screen is S·X, while the photo only overhangs the frame by (S−1)·W/2
// on each side. With the old numbers (S = 1.08, X = 60px, W = 1080) that was 64.8px of travel
// against 43.2px of overhang: the image slid off its own edge and ~22px of black appeared down one
// side. Reported as "the moving effect reveals a black part on the left or right".
//
// So the scale is DERIVED from the travel rather than picked by eye:
//     S·PAN ≤ (S−1)·W/2   ⇒   S ≥ 1 / (1 − 2·PAN/W)
const FRAME_W = 1080;          // the reel is rendered 1080×1920
const PAN = 60;                // px of travel
/** The smallest scale that keeps a PAN-px pan inside the frame. 1.125 at 60px on 1080. */
export const PAN_MIN_SCALE = 1 / (1 - (2 * PAN) / FRAME_W);
/** …plus a little margin, so rounding at render time can't shave a black hairline. */
const PAN_SCALE = Math.round((PAN_MIN_SCALE + 0.02) * 1000) / 1000;

export function kenBurnsTransform(kind: KenBurns, p: number): { scale: number; x: number; y: number } {
  switch (kind) {
    case "zoom_in": return { scale: 1 + 0.12 * p, x: 0, y: 0 };
    case "zoom_out": return { scale: 1.12 - 0.12 * p, x: 0, y: 0 };
    case "pan_left": return { scale: PAN_SCALE, x: -PAN * p, y: 0 };
    case "pan_right": return { scale: PAN_SCALE, x: PAN * p, y: 0 };
    case "still": default: return { scale: 1, x: 0, y: 0 };
  }
}

/**
 * Does this transform still cover the whole frame? True when the scaled photo's edges stay outside
 * the frame's edges. Exported so the tests can assert the invariant for every move we ship rather
 * than trusting the arithmetic above.
 */
export function coversFrame(
  { scale, x, y }: { scale: number; x: number; y: number },
  w = FRAME_W, h = 1920,
): boolean {
  return Math.abs(scale * x) <= ((scale - 1) * w) / 2 + 1e-9
    && Math.abs(scale * y) <= ((scale - 1) * h) / 2 + 1e-9;
}

// ── TAP-TO-FOCUS ZOOM ──────────────────────────────────────────────────────────────────────
//
// A shot picked full-screen in the picker can still put its subject in a corner of the frame at
// 5% of it (a kitesurfer far out on the water). This centers and magnifies a chosen point of the
// SOURCE photo, using its real dimensions — not the already-cropped 9:16 frame.
//
// DELIBERATELY NOT `object-fit: cover` + `transform`. That was the first attempt, and it doesn't
// work: `object-fit: cover` with the default center position throws away everything outside a
// FIXED, centered w×h crop window before any `transform` runs — so a `transform: scale/translate`
// on top can only pan and zoom WITHIN whatever survived that crop. For an off-centered subject on
// a wide or tall photo, the crop has usually already discarded him; no transform can bring back
// pixels the browser already cropped out. (Caught by a test that put the frame-coverage math from
// `coversFrame` up against a real 1600×900 source and got a result off by nearly 3×.)
//
// This returns an absolute CSS box instead — explicit pixel width/height/left/top for the WHOLE,
// UNCROPPED image, sized so the chosen point lands at frame-center and nothing outside the image
// is ever asked to render:
//   1. `coverScale` is the scale at which the whole image, uncropped, just covers the frame
//      (matches plain object-fit:cover at zoom=1 — this is the "no zoom" baseline).
//   2. `zoom` (≥1) magnifies beyond that baseline — the "how much closer" dial.
//   3. Position the image so source point (focusX, focusY) — a fraction of image pixels — sits at
//      the frame's center: left = frameW/2 − focusX·width.
//   4. Clamp left/top to [frameW−width, 0] so the image can never retreat from covering the frame
//      — the same "no black edges" invariant as the pan/zoom moves, expressed in absolute-box
//      terms instead of transform terms.
export function zoomFocusBox(
  focusX: number, focusY: number, imgW: number, imgH: number, zoom: number,
  frameW = FRAME_W, frameH = 1920,
): { width: number; height: number; left: number; top: number } {
  const coverScale = Math.max(frameW / imgW, frameH / imgH) * Math.max(1, zoom);
  const width = imgW * coverScale;
  const height = imgH * coverScale;
  const left = Math.max(frameW - width, Math.min(0, frameW / 2 - focusX * width));
  const top = Math.max(frameH - height, Math.min(0, frameH / 2 - focusY * height));
  return { width, height, left, top };
}

// ── SWEEP: PAN ACROSS A GROUP THE FRAME CAN'T HOLD ─────────────────────────────────────────
//
// A landscape group photo in a 9:16 frame shows well under half its width (a 4:3 photo: 42%).
// Centering on the faces' centroid still cut whoever stood at the ends of the line — "no one should
// be missed". So when the faces reach wider than the frame can show, the shot PANS: the window starts
// on the leftmost person and travels to the rightmost. The photo is shown at plain cover scale (the
// most of it that fits the frame's height), so nothing is magnified away.
const SWEEP_MARGIN = 0.03;   // a little room past the outermost face boxes (hair, shoulders)

/** Window centres (0..1 of image width) for a pan across `span`, or null when everyone fits. */
export function sweepFor(
  span: [number, number], imgW: number, imgH: number, frameW = 1080, frameH = 1920,
): { from: number; to: number } | null {
  if (!(imgW > 0 && imgH > 0)) return null;
  const width = imgW * Math.max(frameW / imgW, frameH / imgH);
  const visible = frameW / width;                  // fraction of the photo's width on screen
  if (visible >= 0.999) return null;               // nothing is hidden left/right
  const a = Math.max(0, span[0] - SWEEP_MARGIN), b = Math.min(1, span[1] + SWEEP_MARGIN);
  if (b - a <= visible) return null;               // the whole group already fits
  const half = visible / 2;
  const clamp = (c: number) => Math.min(1 - half, Math.max(half, c));
  return { from: clamp(a + half), to: clamp(b - half) };
}

/** Absolute box for the uncropped photo with window centre `cx` (0..1 of width) in the frame. */
export function sweepBox(
  cx: number, imgW: number, imgH: number, focusY = 0.5, frameW = 1080, frameH = 1920,
): { width: number; height: number; left: number; top: number } {
  const s = Math.max(frameW / imgW, frameH / imgH);
  const width = imgW * s, height = imgH * s;
  const left = Math.min(0, Math.max(frameW - width, frameW / 2 - cx * width));
  const top = Math.min(0, Math.max(frameH - height, frameH / 2 - focusY * height));
  return { width, height, left, top };
}
