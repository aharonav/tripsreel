import { useCurrentFrame, interpolate, spring, useVideoConfig, AbsoluteFill } from "remotion";

export const Caption: React.FC<{ text: string; style: "kinetic_pop" | "fade" }> = ({ text, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = style === "kinetic_pop"
    ? spring({ frame, fps, config: { damping: 12 } })
    : interpolate(frame, [0, 15], [0, 1], { extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", padding: 120 }}>
      <div style={{
        color: "white", fontSize: 64, fontWeight: 800, textAlign: "center",
        textShadow: "0 4px 24px rgba(0,0,0,0.6)",
        opacity: style === "fade" ? enter : 1,
        transform: style === "kinetic_pop" ? `scale(${enter})` : "none",
      }}>{text}</div>
    </AbsoluteFill>
  );
};
