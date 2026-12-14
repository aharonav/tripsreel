import { AbsoluteFill, useCurrentFrame, useVideoConfig, interpolate, spring, delayRender, continueRender } from "remotion";
import { asset } from "./asset";
import { useState, useEffect } from "react";

const HEBREW = /[֐-׿؀-ۿ]/;

// The group's sign-off ("next year again 🥂") as the film's LAST SHOT — its own held card straight
// after the closing group photo, two bars long, with a slow push-in so it lands like a final frame.
// It replaces the CTA end-card: the film ends on the group's own words, not a URL.
export const ClosingLine: React.FC<{
  text: string; durationFrames: number; url?: string; bg?: string; accent?: string;
}> = ({ text, durationFrames, url, bg = "#0b1016", accent = "#5CE6C0" }) => {
  const frame = useCurrentFrame();
  const { fps, height } = useVideoConfig();

  const [handle] = useState(() => delayRender("heebo-closing"));
  useEffect(() => {
    const ff = new FontFace("Heebo", `url(${asset("fonts/Heebo.ttf")})`);
    ff.load().then((f) => { document.fonts.add(f); continueRender(handle); }).catch(() => continueRender(handle));
  }, [handle]);

  // Slow push-in across the whole card (never a snap) + a settling spring on the text itself.
  const zoom = interpolate(frame, [0, Math.max(1, durationFrames)], [1, 1.09], { extrapolateRight: "clamp" });
  const pop = spring({ frame, fps, config: { damping: 15 }, durationInFrames: 24 });
  const op = interpolate(frame, [2, 18], [0, 1], { extrapolateRight: "clamp" });
  const ruleW = interpolate(frame, [14, 40], [0, 190], { extrapolateRight: "clamp" });
  // Fade the whole card out at the very end so the film resolves rather than cutting to black.
  const out = interpolate(frame, [durationFrames - 10, durationFrames], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const rtl = HEBREW.test(text);

  // Show only the HOST ("tripsreel.com"), never the long per-clip url.
  let brand = "";
  try { if (url) brand = new URL(url).host.replace(/^www\./, ""); } catch { brand = ""; }
  // The brand arrives after the line has landed — the group's words read first.
  const brandOp = interpolate(frame, [26, 44], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

  return (
    <AbsoluteFill style={{ backgroundColor: bg, opacity: out }}>
      {/* Soft radial glow behind the words, scaled with the push-in. */}
      <AbsoluteFill style={{
        transform: `scale(${zoom})`,
        background: `radial-gradient(circle at 50% 46%, ${accent}1f 0%, transparent 58%)`,
      }} />
      <AbsoluteFill style={{
        justifyContent: "center", alignItems: "center", padding: "0 9%",
        transform: `scale(${zoom})`,
      }}>
        <div style={{ textAlign: "center", opacity: op, transform: `translateY(${(1 - pop) * 18}px)` }}>
          <div style={{
            fontFamily: "Heebo, 'Noto Color Emoji', system-ui, sans-serif",
            direction: rtl ? "rtl" : "ltr",
            fontWeight: 700,
            fontSize: Math.round(height * 0.052),
            lineHeight: 1.25,
            color: "#fff",
            letterSpacing: "-.015em",
            textShadow: "0 4px 30px rgba(0,0,0,.5)",
          }}>
            {text}
          </div>
          <div style={{
            width: ruleW, height: 3, margin: "22px auto 0", borderRadius: 2,
            background: accent, boxShadow: `0 0 20px ${accent}`,
          }} />
        </div>
      </AbsoluteFill>

      {/* Brand, pinned to the very bottom UNDER the sign-off — just the host, never the long clip
          url, and it fades in last so the group's words land first. Sits outside the push-in so it
          stays rock-steady while the card zooms. */}
      {brand && (
        <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", paddingBottom: Math.round(height * 0.055) }}>
          <div style={{ opacity: brandOp, textAlign: "center" }}>
            <div style={{
              fontFamily: "Heebo, system-ui, sans-serif", fontSize: Math.round(height * 0.0115),
              fontWeight: 600, letterSpacing: ".22em", textTransform: "uppercase",
              color: "rgba(255,255,255,.42)", marginBottom: 5,
            }}>make yours at</div>
            <div style={{
              fontFamily: "Heebo, system-ui, sans-serif", fontSize: Math.round(height * 0.019),
              fontWeight: 700, color: accent, letterSpacing: ".01em",
            }}>{brand}</div>
          </div>
        </AbsoluteFill>
      )}
    </AbsoluteFill>
  );
};
