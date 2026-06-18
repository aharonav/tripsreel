import { AbsoluteFill, Img, useCurrentFrame } from "remotion";
import { kenBurnsTransform } from "./kenburns";
import { KenBurns } from "../editplan/types";

export const KenBurnsImage: React.FC<{ src: string; kind: KenBurns; durationFrames: number }> = ({ src, kind, durationFrames }) => {
  const frame = useCurrentFrame();
  const p = Math.min(1, frame / Math.max(1, durationFrames));
  const { scale, x, y } = kenBurnsTransform(kind, p);
  return (
    <AbsoluteFill style={{ backgroundColor: "black", overflow: "hidden" }}>
      <Img src={src} style={{ width: "100%", height: "100%", objectFit: "cover",
        transform: `scale(${scale}) translate(${x}px, ${y}px)` }} />
    </AbsoluteFill>
  );
};
