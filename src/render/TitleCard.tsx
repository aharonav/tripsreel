import { AbsoluteFill, useCurrentFrame, useVideoConfig, interpolate, spring, delayRender, continueRender } from "remotion";
import { asset } from "./asset";
import { useState, useEffect } from "react";

const HEBREW = /[֐-׿]/;

// Designed card: title scales/fades in over a dark gradient, subtitle + hairline rule,
// and an optional URL footer (the viral "make yours" call-to-action).
export const TitleCard: React.FC<{ title: string; subtitle?: string; url?: string; bg?: string; accent?: string }> = ({ title, subtitle, url, bg, accent }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const [handle] = useState(() => delayRender("heebo-title"));
  useEffect(() => {
    const ff = new FontFace("Heebo", `url(${asset("fonts/Heebo.ttf")})`);
    ff.load().then((f) => { document.fonts.add(f); continueRender(handle); }).catch(() => continueRender(handle));
  }, [handle]);

  const pop = spring({ frame, fps, config: { damping: 14 } });
  const titleOp = interpolate(frame, [0, 14], [0, 1], { extrapolateRight: "clamp" });
  const subOp = interpolate(frame, [12, 26], [0, 1], { extrapolateRight: "clamp" });
  const ruleW = interpolate(frame, [10, 30], [0, 220], { extrapolateRight: "clamp" });
  const dir = HEBREW.test(title) ? "rtl" : "ltr";

  return (
    <AbsoluteFill style={{
      background: bg ?? "radial-gradient(circle at 50% 40%, #1b2a4a 0%, #0a0f1c 70%, #05070d 100%)",
      justifyContent: "center", alignItems: "center", fontFamily: "Heebo, sans-serif", direction: dir,
    }}>
      <div style={{
        color: "white", fontSize: 96, fontWeight: 800, letterSpacing: 1,
        opacity: titleOp, transform: `scale(${0.9 + 0.1 * pop})`, textAlign: "center",
        textShadow: "0 6px 40px rgba(0,0,0,0.5)",
      }}>{title}</div>
      <div style={{ width: ruleW, height: 3, background: accent ?? "rgba(255,255,255,0.7)", margin: "34px 0", borderRadius: 2 }} />
      {subtitle && (
        <div style={{ color: "rgba(255,255,255,0.82)", fontSize: 42, fontWeight: 500, opacity: subOp, textAlign: "center" }}>
          {subtitle}
        </div>
      )}
      {url && (
        <div style={{ position: "absolute", bottom: 120, width: "100%", opacity: subOp, direction: "ltr", textAlign: "center" }}>
          <div style={{ color: "rgba(255,255,255,0.5)", fontSize: 26, fontWeight: 600, letterSpacing: 5 }}>MAKE YOURS AT</div>
          {/* Show the clean brand host, never the long /clip/<id> deep link. */}
          <div style={{ color: accent ?? "#5ad1b0", fontSize: 48, fontWeight: 800, letterSpacing: 1, marginTop: 12 }}>
            {url.replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "")}
          </div>
        </div>
      )}
    </AbsoluteFill>
  );
};
