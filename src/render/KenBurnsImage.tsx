import { AbsoluteFill, Img, useCurrentFrame } from "remotion";
import { kenBurnsTransform } from "./kenburns";
import { KenBurns } from "../editplan/types";

export const KenBurnsImage: React.FC<{ src: string; kind: KenBurns; durationFrames: number; punch?: boolean }> = ({ src, kind, durationFrames, punch }) => {
  const frame = useCurrentFrame();
  const p = Math.min(1, frame / Math.max(1, durationFrames));
  let scale: number, x = 0, y = 0;
  if (punch) {
    // Drop hit: slam in big and settle — a centered zoom-punch.
    const settle = Math.min(1, frame / 12);
    scale = 1.35 - 0.27 * settle; // 1.35 -> 1.08
  } else {
    ({ scale, x, y } = kenBurnsTransform(kind, p));
  }
  return (
    <AbsoluteFill style={{ backgroundColor: "black", overflow: "hidden" }}>
      <Img src={src} style={{ width: "100%", height: "100%", objectFit: "cover",
        transform: `scale(${scale}) translate(${x}px, ${y}px)` }} />
    </AbsoluteFill>
  );
};
