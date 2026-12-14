import { LandingDropzone } from "./components/LandingDropzone";
import { DemoReel } from "./components/DemoReel";
import { MobileStart } from "./components/MobileStart";
import { ResumeReel } from "./components/ResumeReel";

// S1 — Start. Mobile-first single column; on desktop (≥940px) it becomes a two-column hero with a
// demo reel on the right (see .landing in globals.css). "How it works" sits full-width below.
const SHARE_MSG: Record<string, string> = {
  txtonly: "That export had no media — re-export the chat with “Include media” for a richer reel, or use 📸 Photos below.",
  error: "Couldn’t open that shared file. Try picking it below instead.",
  empty: "Nothing came through from the share — pick your file below.",
  getmethod: "That share didn’t include the file — pick your WhatsApp export below instead.",
};

const STEPS = [
  { n: "1", t: "Drop the trip", d: "Your group’s WhatsApp chat export, or everyone’s photos." },
  { n: "2", t: "AI edits it", d: "Finds the best moments, recognizes faces, cuts to the beat." },
  { n: "3", t: "Everyone reshares", d: "A vertical reel made for the group chat it came from." },
];

export default async function Home({ searchParams }: { searchParams: Promise<{ share?: string }> }) {
  const { share } = await searchParams;
  const note = share ? SHARE_MSG[share] : undefined;
  return (
    <>
      {/* Phones: the immersive full-screen start (TripsReel.dc.html). Desktop: the marketing
          landing below. Exactly one is visible per breakpoint (CSS), so no double video. */}
      <MobileStart note={note} />

      <div className="desktop-landing">
      <div className="landing">
        <div className="landing-main">
          {note && (
            <div style={{ marginBottom: 14, padding: "11px 13px", borderRadius: 12, fontSize: 12.5, lineHeight: 1.45, color: "#ffd9a8", background: "rgba(255,170,80,.08)", border: "1px solid rgba(255,170,80,.25)" }}>{note}</div>
          )}
          <div className="eyebrow" style={{ marginBottom: 12 }}>✈️ Made for group trips</div>
          <h1 style={{ fontSize: "clamp(27px,6vw,42px)", lineHeight: 1.08, fontWeight: 700, letterSpacing: "-.03em", margin: "0 0 12px" }}>
            Your group’s trip,<br />turned into a <span className="grad-text">movie</span> 🎬
          </h1>
          <p style={{ fontSize: "clamp(14px,1.5vw,16px)", lineHeight: 1.55, color: "var(--muted)", margin: "0 0 24px", maxWidth: 480 }}>
            That trip with your friends is buried in the group chat and everyone’s camera roll. Drop it in — AI finds the best moments and cuts one cinematic, beat-synced reel <b style={{ color: "var(--text)", fontWeight: 600 }}>the whole crew</b> will want to rewatch.
          </p>

          <ResumeReel variant="inline" />
          <LandingDropzone />

          <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 16, fontSize: 11, color: "var(--faint)", fontFamily: "var(--mono)" }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#5CE6C0" strokeWidth="2"><rect x="4" y="11" width="16" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
            Encrypted · your photos are deleted after 14 days
          </div>

          {/* Mobile-only: a tap-to-play sample below the upload (desktop shows it in the hero). */}
          <div className="demo-mobile">
            <div className="mono" style={{ fontSize: 10.5, letterSpacing: ".08em", color: "var(--faint)", margin: "26px 0 12px" }}>SEE A 15-SECOND SAMPLE</div>
            <DemoReel tapToPlay poster="/demo-poster.jpg" />
          </div>
        </div>

        <div className="landing-demo">
          <DemoReel />
        </div>
      </div>

      {/* How it works — full-width below the hero; 3-up on desktop, stacked on mobile. */}
      <div className="landing-extra" id="how" style={{ scrollMarginTop: 80 }}>
        <div className="card" style={{ padding: 20 }}>
          <div style={{ height: 4, borderRadius: 99, marginBottom: 16, background: "linear-gradient(90deg,var(--teal),var(--cyan),var(--purple))", backgroundSize: "200% 100%", animation: "tr-shimmer 2.4s linear infinite", opacity: 0.85 }} />
          <div className="mono" style={{ fontSize: 10.5, letterSpacing: ".08em", color: "var(--faint)", marginBottom: 16 }}>HOW IT WORKS</div>
          <div className="hiw-grid">
            {STEPS.map((s) => (
              <div key={s.n} style={{ display: "flex", gap: 13, alignItems: "flex-start", marginBottom: 16 }}>
                <span style={{ flex: "none", width: 26, height: 26, borderRadius: "50%", background: "linear-gradient(135deg,var(--teal),var(--cyan))", color: "#04221d", fontWeight: 700, fontSize: 13, display: "flex", alignItems: "center", justifyContent: "center" }}>{s.n}</span>
                <div>
                  <div style={{ fontSize: 14.5, fontWeight: 600, marginBottom: 2 }}>{s.t}</div>
                  <div style={{ fontSize: 12.5, color: "var(--muted)", lineHeight: 1.5 }}>{s.d}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      </div>
    </>
  );
}
