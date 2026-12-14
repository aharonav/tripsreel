import { AbsoluteFill, Img, useCurrentFrame } from "remotion";
import { kenBurnsTransform, zoomFocusBox, sweepBox } from "./kenburns";
import { KenBurns } from "../editplan/types";

export const KenBurnsImage: React.FC<{
  src: string; kind: KenBurns; durationFrames: number; punch?: boolean; buildup?: boolean;
  fit?: "cover" | "contain"; focusX?: number; focusY?: number;
  zoomFocus?: { x: number; y: number; imgW: number; imgH: number; zoom: number };
  sweep?: { from: number; to: number; imgW: number; imgH: number };
}> = ({ src, kind, durationFrames, punch, buildup, fit, focusX, focusY, zoomFocus, sweep }) => {
  const frame = useCurrentFrame();
  const p = Math.min(1, frame / Math.max(1, durationFrames));
  // TAP-TO-FOCUS: a user-chosen point, held static and magnified. Absolute box, not
  // object-fit:cover + transform — see zoomFocusBox's own comment for why that first attempt
  // silently cropped the subject out before any transform ran.
  if (zoomFocus) {
    const box = zoomFocusBox(zoomFocus.x, zoomFocus.y, zoomFocus.imgW, zoomFocus.imgH, zoomFocus.zoom);
    return (
      <AbsoluteFill style={{ backgroundColor: "black", overflow: "hidden" }}>
        <Img src={src} style={{ position: "absolute", left: box.left, top: box.top, width: box.width, height: box.height, maxWidth: "none" }} />
      </AbsoluteFill>
    );
  }
  // SWEEP: a group wider than the frame — pan from the leftmost person to the rightmost (eased, so
  // it starts and lands gently). Same absolute-box approach as tap-to-focus: object-fit:cover would
  // have cropped the people at the ends before any transform ran. On the drop it still punches in.
  if (sweep && !zoomFocus) {
    const e = 0.5 - 0.5 * Math.cos(Math.PI * p);
    const reverse = kind === "pan_left";
    const cx = reverse ? sweep.to + (sweep.from - sweep.to) * e : sweep.from + (sweep.to - sweep.from) * e;
    const box = sweepBox(cx, sweep.imgW, sweep.imgH, focusY ?? 0.5);
    const s = punch ? 1.15 - 0.15 * Math.min(1, frame / 12) : 1;   // the drop's slam, settling to 1
    return (
      <AbsoluteFill style={{ backgroundColor: "black", overflow: "hidden" }}>
        <Img src={src} style={{ position: "absolute", left: box.left, top: box.top, width: box.width, height: box.height, maxWidth: "none",
          transform: `scale(${s})`, transformOrigin: `${540 - box.left}px ${960 - box.top}px` }} />
      </AbsoluteFill>
    );
  }
  // "contain": show the WHOLE photo (e.g. a landscape group shot in a 9:16 frame) so nobody is
  // cropped out — over a blurred fill of the same image so there are no hard black bars. Held still.
  if (fit === "contain") {
    return (
      <AbsoluteFill style={{ backgroundColor: "black", overflow: "hidden" }}>
        <Img src={src} style={{ width: "100%", height: "100%", objectFit: "cover", transform: "scale(1.12)", filter: "blur(30px) brightness(0.55)" }} />
        <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>
          <Img src={src} style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} />
        </AbsoluteFill>
      </AbsoluteFill>
    );
  }
  let scale: number, x = 0, y = 0;
  if (punch) {
    // Drop hit: slam in big and settle — a centered zoom-punch.
    const settle = Math.min(1, frame / 12);
    scale = 1.35 - 0.27 * settle; // 1.35 -> 1.08
  } else if (buildup) {
    // Build-up: HOLD one image and RUSH in — an accelerating push-in with an intensifying shake that
    // "blows" on the drop. Cubic ease so it's calm at first then rushes hard at the very end (matching
    // the accelerating snare roll into the boom); the shake stays subtle, then snaps in the last beat.
    // Scale always outruns the shake so the translate never exposes a black edge — works on any photo.
    const ease = p * p * p;                       // cubic: calm start, hard rush at the end
    scale = 1.06 + 0.62 * ease;                   // 1.06 -> 1.68 (aggressive push-in)
    const amp = 3 + 27 * (ease * ease);           // near-still, then a hard snap right before the drop
    const freq = 1.8 + 3.6 * ease;                // vibration speeds up into the drop
    x = Math.sin(frame * freq) * amp;
    y = Math.cos(frame * freq * 1.15) * amp;
  } else {
    ({ scale, x, y } = kenBurnsTransform(kind, p));
  }
  // Crop toward the faces: the detected face centroid becomes object-position, so a wide/off-centre
  // group photo keeps its people in the 9:16 frame instead of blindly cropping the geometric center.
  const objectPosition = `${Math.round((focusX ?? 0.5) * 100)}% ${Math.round((focusY ?? 0.5) * 100)}%`;
  return (
    <AbsoluteFill style={{ backgroundColor: "black", overflow: "hidden" }}>
      <Img src={src} style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition,
        transform: `scale(${scale}) translate(${x}px, ${y}px)` }} />
    </AbsoluteFill>
  );
};
