import { useCurrentFrame, interpolate, spring, useVideoConfig, AbsoluteFill, delayRender, continueRender } from "remotion";
import { asset } from "./asset";
import { useState, useEffect } from "react";
import { CaptionStyle } from "../editplan/types";

const HEBREW = /[֐-׿]/;

export const Caption: React.FC<{ text: string; style: CaptionStyle; sender?: string; time?: string }> = ({ text, style, sender, time }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // Load Heebo (Hebrew + Latin) before rendering so RTL captions don't render as tofu.
  const [handle] = useState(() => delayRender("heebo-font"));
  useEffect(() => {
    const ff = new FontFace("Heebo", `url(${asset("fonts/Heebo.ttf")})`);
    ff.load().then((f) => { document.fonts.add(f); continueRender(handle); }).catch(() => continueRender(handle));
  }, [handle]);

  const rtl = HEBREW.test(text);
  const font = "Heebo, 'Noto Color Emoji', sans-serif";  // Heebo has no emoji glyphs → colour-emoji fallback

  if (style === "message") {
    // WhatsApp-style incoming chat bubble (RTL for Hebrew), with optional sender + time.
    const op = interpolate(frame, [0, 10], [0, 1], { extrapolateRight: "clamp" });
    const rise = interpolate(frame, [0, 12], [26, 0], { extrapolateRight: "clamp" });
    // Sit in the SAFE ZONE, ~24% up from the bottom. The bottom fifth of a 9:16 frame is covered by
    // the editor's toolbar AND by Instagram/TikTok's own UI (caption, buttons) once posted — a bubble
    // at ~11% was hidden in both. 460/1920 ≈ 24% clears them.
    return (
      <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: rtl ? "flex-end" : "flex-start", padding: 60, paddingBottom: 460 }}>
        <div style={{
          // Accurate WhatsApp (dark) incoming bubble: #202c33 body, colored sender, gray
          // timestamp with blue double-tick, and the squared "tail" corner.
          fontFamily: font, direction: rtl ? "rtl" : "ltr",
          background: "#202c33", color: "#e9edef", fontSize: 42, fontWeight: 400,
          lineHeight: 1.32, padding: "12px 16px 9px", maxWidth: "80%",
          borderRadius: 14, borderTopLeftRadius: rtl ? 14 : 4, borderTopRightRadius: rtl ? 4 : 14,
          boxShadow: "0 10px 30px rgba(0,0,0,0.5)", position: "relative",
          opacity: op, transform: `translateY(${rise}px)`,
        }}>
          {sender && <div style={{ color: "#53bdeb", fontWeight: 700, fontSize: 30, marginBottom: 3 }}>{sender}</div>}
          <span style={{ paddingInlineEnd: time ? 104 : 0 }}>{text}</span>
          {time && (
            <span style={{ position: "absolute", bottom: 9, insetInlineEnd: 14, color: "#8696a0", fontSize: 22, fontWeight: 400, whiteSpace: "nowrap" }}>
              {time} <span style={{ color: "#53bdeb", letterSpacing: -3 }}>✓✓</span>
            </span>
          )}
        </div>
      </AbsoluteFill>
    );
  }

  // Title-style caption (fade or kinetic_pop), now Hebrew-capable.
  const enter = style === "kinetic_pop"
    ? spring({ frame, fps, config: { damping: 12 } })
    : interpolate(frame, [0, 12], [0, 1], { extrapolateRight: "clamp" });
  return (
    <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", padding: 120, paddingBottom: 440 }}>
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
