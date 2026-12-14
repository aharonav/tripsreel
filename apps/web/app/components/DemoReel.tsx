"use client";
import { useRef, useState } from "react";

// A phone-framed sample reel for the landing. /demo-reel.mp4 is a privacy-safe montage from Mixkit
// stock (free commercial license) — no real users. Desktop autoplays; mobile is tap-to-play (poster
// + ▶) so we don't burn mobile data. Either way it plays once, then a tap replays.
const DEMO_URL = process.env.NEXT_PUBLIC_DEMO_REEL_URL ?? "/demo-reel.mp4";

export function DemoReel({ tapToPlay = false, poster }: { tapToPlay?: boolean; poster?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [started, setStarted] = useState(!tapToPlay);  // desktop starts immediately
  const [ended, setEnded] = useState(false);

  if (!DEMO_URL) {
    return <div className="phone-frame"><div className="phone-ph"><div className="play-dot">▶</div><div>your trip, beat-synced</div></div></div>;
  }

  const replay = () => { const v = ref.current; if (v) { v.currentTime = 0; v.play(); setEnded(false); } };
  const onClick = ended ? replay : (!started ? () => setStarted(true) : undefined);

  return (
    <div className="phone-frame" onClick={onClick} style={{ cursor: ended || !started ? "pointer" : "default" }}>
      {started ? (
        <video ref={ref} src={DEMO_URL} autoPlay muted playsInline preload="metadata" poster={poster} className="phone-video" onEnded={() => setEnded(true)} />
      ) : poster ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={poster} alt="Sample reel" className="phone-video" />
      ) : (
        <div className="phone-ph" />
      )}
      {(!started || ended) && (
        <button className="phone-replay" onClick={onClick} aria-label={ended ? "Replay" : "Play sample"}>
          <span className="play-dot">{ended ? "↻" : "▶"}</span>
          <span>{ended ? "Replay" : "Play sample"}</span>
        </button>
      )}
    </div>
  );
}
