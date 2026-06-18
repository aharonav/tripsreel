import { useCurrentFrame, interpolate, spring, useVideoConfig, AbsoluteFill, staticFile, delayRender, continueRender } from "remotion";
import { useState, useEffect } from "react";
import { CaptionStyle } from "../editplan/types";

const HEBREW = /[֐-׿]/;

export const Caption: React.FC<{ text: string; style: CaptionStyle }> = ({ text, style }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // Load Heebo (Hebrew + Latin) before rendering so RTL captions don't render as tofu.
  const [handle] = useState(() => delayRender("heebo-font"));
  useEffect(() => {
    const ff = new FontFace("Heebo", `url(${staticFile("fonts/Heebo.ttf")})`);
    ff.load().then((f) => { document.fonts.add(f); continueRender(handle); }).catch(() => continueRender(handle));
  }, [handle]);

  const rtl = HEBREW.test(text);
  const font = "Heebo, sans-serif";

  if (style === "message") {
    // WhatsApp-style incoming chat bubble (RTL for Hebrew).
    const op = interpolate(frame, [0, 10], [0, 1], { extrapolateRight: "clamp" });
    const rise = interpolate(frame, [0, 12], [26, 0], { extrapolateRight: "clamp" });
    return (
      <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: rtl ? "flex-end" : "flex-start", padding: 64, paddingBottom: 200 }}>
        <div style={{
          fontFamily: font, direction: rtl ? "rtl" : "ltr",
          background: "#ffffff", color: "#111827", fontSize: 46, fontWeight: 500,
          lineHeight: 1.3, padding: "22px 30px", borderRadius: 24, maxWidth: "80%",
          boxShadow: "0 10px 34px rgba(0,0,0,0.4)",
          opacity: op, transform: `translateY(${rise}px)`,
        }}>{text}</div>
      </AbsoluteFill>
    );
  }

  // Title-style caption (fade or kinetic_pop), now Hebrew-capable.
  const enter = style === "kinetic_pop"
    ? spring({ frame, fps, config: { damping: 12 } })
    : interpolate(frame, [0, 12], [0, 1], { extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", padding: 120 }}>
      <div style={{
        fontFamily: font, direction: rtl ? "rtl" : "ltr",
        color: "white", fontSize: 64, fontWeight: 800, textAlign: "center",
        textShadow: "0 4px 24px rgba(0,0,0,0.6)",
        opacity: style === "fade" ? enter : 1,
        transform: style === "kinetic_pop" ? `scale(${enter})` : "none",
      }}>{text}</div>
    </AbsoluteFill>
  );
};
