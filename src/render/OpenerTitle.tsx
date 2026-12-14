import { AbsoluteFill, useCurrentFrame, useVideoConfig, interpolate, spring, delayRender, continueRender } from "remotion";
import { asset } from "./asset";
import { useState, useEffect } from "react";

const HEBREW = /[֐-׿؀-ۿ]/;

// The trip title as a transparent OVERLAY on the opening seconds — the strongest shot plays from
// frame 1 underneath (no title card that delays the hook), while the place + date rise and fade over
// it, then clear. Bookends the closing sign-off card so the reel reads like a real film.
export const OpenerTitle: React.FC<{
  title: string; subtitle?: string; durationFrames: number; accent?: string;
}> = ({ title, subtitle, durationFrames, accent = "#5CE6C0" }) => {
  const frame = useCurrentFrame();
  const { fps, height } = useVideoConfig();

  const [handle] = useState(() => delayRender("heebo-opener"));
  useEffect(() => {
    const ff = new FontFace("Heebo", `url(${asset("fonts/Heebo.ttf")})`);
    ff.load().then((f) => { document.fonts.add(f); continueRender(handle); }).catch(() => continueRender(handle));
  }, [handle]);

  // Fade in, hold, then fade out before the overlay ends — so it never fights the reel's motion.
  const inOp = interpolate(frame, [4, 20], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const outOp = interpolate(frame, [durationFrames - 18, durationFrames - 4], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const op = Math.min(inOp, outOp);
  const rise = spring({ frame, fps, config: { damping: 18 }, durationInFrames: 30 });
  const ruleW = interpolate(frame, [12, 34], [0, 150], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const rtl = HEBREW.test(title);

  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", pointerEvents: "none" }}>
      {/* legibility scrim — a soft radial darken behind the centered title so it reads on any shot
          (bright, busy or low-contrast) without hiding the photo. */}
      <AbsoluteFill style={{ background: "radial-gradient(60% 40% at 50% 50%, rgba(4,8,11,.66) 0%, rgba(4,8,11,.28) 55%, transparent 78%)", opacity: op }} />
      <div style={{
        position: "relative", width: "100%", padding: "0 9%",
        textAlign: "center", opacity: op, transform: `translateY(${(1 - rise) * 22}px)`,
      }}>
        <div style={{
          fontFamily: "Heebo, 'Noto Color Emoji', system-ui, sans-serif",
          direction: rtl ? "rtl" : "ltr", fontWeight: 700,
          fontSize: Math.round(height * 0.052), lineHeight: 1.1, letterSpacing: "-.02em",
          color: "#fff", textShadow: "0 3px 30px rgba(0,0,0,.7)",
        }}>{title}</div>
        <div style={{ width: ruleW, height: 2, margin: "16px auto", borderRadius: 2, background: accent, boxShadow: `0 0 18px ${accent}` }} />
        {subtitle && (
          <div style={{
            fontFamily: "'Space Mono', ui-monospace, monospace", fontSize: Math.round(height * 0.016),
            letterSpacing: ".22em", textTransform: "uppercase", color: "rgba(255,255,255,.85)",
            textShadow: "0 2px 14px rgba(0,0,0,.65)",
          }}>{subtitle}</div>
        )}
      </div>
    </AbsoluteFill>
  );
};
