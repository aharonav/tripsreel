import { useCurrentFrame, interpolate, spring, useVideoConfig, AbsoluteFill, staticFile, delayRender, continueRender } from "remotion";
import { useState, useEffect } from "react";
import { CaptionStyle } from "../editplan/types";

const HEBREW = /[֐-׿]/;

export const Caption: React.FC<{ text: string; style: CaptionStyle; sender?: string; time?: string }> = ({ text, style, sender, time }) => {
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
    // WhatsApp-style incoming chat bubble (RTL for Hebrew), with optional sender + time.
    const op = interpolate(frame, [0, 10], [0, 1], { extrapolateRight: "clamp" });
    const rise = interpolate(frame, [0, 12], [26, 0], { extrapolateRight: "clamp" });
    return (
      <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: rtl ? "flex-end" : "flex-start", padding: 64, paddingBottom: 210 }}>
        <div style={{
          fontFamily: font, direction: rtl ? "rtl" : "ltr",
          background: "#ffffff", color: "#111827", fontSize: 44, fontWeight: 500,
          lineHeight: 1.3, padding: "16px 22px 12px", borderRadius: 22, maxWidth: "82%",
          boxShadow: "0 10px 34px rgba(0,0,0,0.42)", position: "relative",
          opacity: op, transform: `translateY(${rise}px)`,
        }}>
          {sender && <div style={{ color: "#1f8a70", fontWeight: 700, fontSize: 34, marginBottom: 4 }}>{sender}</div>}
          <span>{text}</span>
          {time && <span style={{ color: "#8a8f98", fontSize: 26, fontWeight: 400, float: rtl ? "left" : "right", marginInlineStart: 14, position: "relative", top: 8 }}>{time} ✓✓</span>}
        </div>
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
