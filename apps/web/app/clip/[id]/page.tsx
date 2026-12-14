"use client";
// THE SHARED REEL — a friend's film landing in a group chat. It is THEIR gift, not our billboard:
// full-bleed reel, sound on tap, share button, and that's it. The TripsReel mark is a whisper at
// the bottom (tappable for anyone curious) — a headline and a "Make yours" button sitting on
// someone's holiday film cheapens the thing they just shared, which is what actually stops it
// being shared again.
//
// A visitor gets the free cut (full-frame, no watermark) and never the paid HD FILE — the paid
// tier is the downloadable full-resolution file, not the right to watch.
import { use, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useJob } from "@/lib/useJob";
import { api } from "@/lib/api";
import { useReelSound } from "@/lib/useReelSound";
import { SoundButton } from "@app/components/SoundButton";

const A = "#5CE6C0", A2 = "#9B8CFF";

export default function ClipPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { job } = useJob(id);
  const url = job?.preview_url || undefined;
  const failed = job?.state === "failed";
  const [sheet, setSheet] = useState(false);
  const [copied, setCopied] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const link = typeof window !== "undefined" ? `${location.origin}/clip/${id}` : "";
  const { muted, blocked, playing, setPlaying, toggleSound, tapVideo } = useReelSound(videoRef, url, { alwaysTry: true });

  useEffect(() => { document.title = "A trip, cut like a movie · TripsReel"; }, []);
  // Count the view once per page load, not per poll.
  useEffect(() => { api.clipViewed(id).catch(() => {}); }, [id]);

  // SHARE APPEARS WHEN THE FILM RESTS. While it plays, the frame belongs to the film — anything
  // floating over it is app furniture on someone's holiday. Pausing is the universal "show me the
  // controls" gesture, so the arrow fades in then.
  //
  // It also shows for the first few seconds, once: hiding a share button completely would be
  // elegant and would quietly kill the one loop that matters — a friend passing the reel on.
  const [greeted, setGreeted] = useState(true);
  useEffect(() => { const t = setTimeout(() => setGreeted(false), 3200); return () => clearTimeout(t); }, []);

  const nativeShare = async () => {
    const nav = navigator as Navigator & { share?: (d: { title?: string; text?: string; url?: string }) => Promise<void> };
    if (nav.share) { try { await nav.share({ title: "Our trip 🎬", text: "Look what our trip turned into", url: link }); return true; } catch { return true; } }
    return false;
  };
  const copy = async () => {
    try { await navigator.clipboard?.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* denied */ }
  };
  const openShare = async () => { if (!(await nativeShare())) setSheet(true); };

  const showShare = !!url && (!playing || greeted);

  const msg = encodeURIComponent(`Look what our trip turned into 🎬 ${link}`);
  const targets = [
    { k: "WhatsApp", href: `https://wa.me/?text=${msg}`, bg: "#25D366", fg: "#04221d" },
    { k: "Telegram", href: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent("Look what our trip turned into 🎬")}`, bg: "#2AABEE", fg: "#04221d" },
    { k: "X", href: `https://twitter.com/intent/tweet?text=${msg}`, bg: "rgba(255,255,255,.12)", fg: "#fff" },
    { k: "Email", href: `mailto:?subject=${encodeURIComponent("Our trip, cut like a movie")}&body=${msg}`, bg: "rgba(255,255,255,.12)", fg: "#fff" },
  ];

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 60, background: "#07080a", display: "flex", justifyContent: "center" }}>
      <div style={{ position: "relative", width: "100%", maxWidth: 480, height: "100dvh", overflow: "hidden", display: "flex", flexDirection: "column" }}>

        {/* FULL BLEED. The reel is 9:16; a phone is ~9:19.5, so `contain` always left a band top and
            bottom. A blurred copy of the video was supposed to fill those, and it doesn't survive
            `filter: blur()` on a <video> on mobile — both elements play (checked: readyState 4,
            not paused) and the band still renders black. Rather than depend on a filter the
            platform may refuse, fill the frame: `cover` crops ~7% off each side on a tall phone,
            which is exactly what Instagram and TikTok do, and the face-aware framing already keeps
            people away from the edges. The blurred layer stays as the backstop for odd aspects. */}
        <div onClick={tapVideo} style={{ position: "absolute", inset: 0, background: "#050608", overflow: "hidden", cursor: "pointer" }}>
          {url && (
            <>
              <video src={url} autoPlay muted loop playsInline aria-hidden
                style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", filter: "blur(30px) brightness(.45)", transform: "scale(1.12)" }} />
              <video ref={videoRef} src={url} autoPlay loop playsInline
                onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
                style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
            </>
          )}
          {url && !playing && (
            <div style={{ position: "absolute", top: "50%", left: "50%", transform: "translate(-50%,-50%)", width: 58, height: 58, borderRadius: "50%", background: "rgba(0,0,0,.45)", backdropFilter: "blur(8px)", display: "flex", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
              <span style={{ width: 0, height: 0, borderLeft: "17px solid #fff", borderTop: "11px solid transparent", borderBottom: "11px solid transparent", marginLeft: 4 }} />
            </div>
          )}
          {/* SOUND IS THE PRODUCT. No browser lets a cold link open with sound (WhatsApp's browser,
              Chrome, Safari alike), so the reel starts silent — and says so in the middle of the
              frame, not in a 10px pill in the corner. Any tap on the film turns it on. */}
          {url && playing && blocked && (
            <div data-testid="tap-for-sound" style={{ position: "absolute", top: "50%", left: "50%", transform: "translate(-50%,-50%)", display: "flex", flexDirection: "column", alignItems: "center", gap: 10, pointerEvents: "none" }}>
              <div style={{ width: 66, height: 66, borderRadius: "50%", background: A, display: "flex", alignItems: "center", justifyContent: "center", boxShadow: "0 12px 40px rgba(92,230,192,.45)", animation: "tr-ring 1.6s ease-in-out infinite" }}>
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#04221d" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M11 5 6.5 9H3v6h3.5L11 19z" fill="#04221d" />
                  <path d="M15.5 8.8a4.5 4.5 0 0 1 0 6.4" /><path d="M18.4 6.2a8.5 8.5 0 0 1 0 11.6" />
                </svg>
              </div>
              <span style={{ fontSize: 13.5, fontWeight: 700, color: "#fff", background: "rgba(0,0,0,.45)", backdropFilter: "blur(8px)", padding: "7px 14px", borderRadius: 99 }}>Tap for sound</span>
            </div>
          )}
        </div>
        <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg,rgba(5,6,8,.34) 0%,rgba(5,6,8,.04) 13%,rgba(5,6,8,0) 40%,rgba(5,6,8,.30) 82%,rgba(5,6,8,.62) 100%)", pointerEvents: "none" }} />

        {/* brand + sound nudge */}
        <div style={{ position: "relative", zIndex: 2, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "calc(14px + env(safe-area-inset-top)) 20px 0", pointerEvents: "none" }}>
          {/* Share lives up here, opposite the sound button. It was on the right rail at 22% — which
              is exactly where the chat bubbles sit (Caption.tsx holds them ~24% up, right-aligned
              for Hebrew), so the arrow covered the messages that are the whole point of the reel. */}
          {url ? (
            <div onClick={openShare} aria-label="Share this reel" data-testid="share"
              style={{ pointerEvents: showShare ? "auto" : "none", opacity: showShare ? 1 : 0, display: "flex", alignItems: "center", gap: 7, cursor: "pointer", transition: "opacity .25s ease, transform .12s ease", filter: "drop-shadow(0 2px 6px rgba(0,0,0,.6))" }}
              onPointerDown={(e) => { (e.currentTarget as HTMLDivElement).style.transform = "scale(.9)"; }}
              onPointerUp={(e) => { (e.currentTarget as HTMLDivElement).style.transform = "scale(1)"; }}
              onPointerLeave={(e) => { (e.currentTarget as HTMLDivElement).style.transform = "scale(1)"; }}>
              <svg width="26" height="26" viewBox="0 0 24 24" fill="#fff" aria-hidden>
                <path d="M14 9V5.5c0-.62.73-.95 1.19-.53l7.2 6.5a.7.7 0 0 1 0 1.06l-7.2 6.5c-.46.42-1.19.09-1.19-.53V15.1c-4.63.07-7.86 1.36-10.2 4.2-.42.5-1.23.13-1.13-.52C2.36 12.6 6.6 9.5 14 9z" />
              </svg>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: "rgba(255,255,255,.95)", textShadow: "0 1px 4px rgba(0,0,0,.7)" }}>Share</span>
            </div>
          ) : <span />}
          {url && <SoundButton muted={muted} blocked={false} onToggle={toggleSound} />}
        </div>

        {/* the pitch + actions */}
        <div style={{ position: "relative", zIndex: 2, flex: 1, display: "flex", flexDirection: "column", justifyContent: "flex-end", padding: "0 20px calc(18px + env(safe-area-inset-bottom))", pointerEvents: "none" }}>
          {!url && !failed && (
            <div style={{ marginBottom: 16, textAlign: "center", color: "rgba(255,255,255,.6)", fontSize: 13 }}>
              <span style={{ display: "inline-block", width: 15, height: 15, border: "2px solid rgba(255,255,255,.2)", borderTopColor: A, borderRadius: "50%", animation: "tr-spin .8s linear infinite", verticalAlign: "-3px", marginRight: 8 }} />
              Loading the reel…
            </div>
          )}
          {failed && <div style={{ marginBottom: 16, textAlign: "center", color: "rgba(255,255,255,.6)", fontSize: 13 }}>This reel isn’t available any more.</div>}

          {/* The whole of our marketing: still one line and still below the reel, but legible now —
              at 9.5px grey it read as a disclaimer nobody would ever tap. The mark makes it a
              recognisable thing to come back to without turning someone's holiday film into an ad. */}
          <Link href="/" style={{ pointerEvents: "auto", textDecoration: "none" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 7, marginTop: 14 }}>
              <span style={{ width: 18, height: 18, borderRadius: 5.5, background: `linear-gradient(135deg,${A},#56D6F5)`, display: "flex", alignItems: "center", justifyContent: "center", flex: "none" }}>
                <span style={{ width: 0, height: 0, borderLeft: "4.5px solid #04221d", borderTop: "3.5px solid transparent", borderBottom: "3.5px solid transparent", marginLeft: 1.5 }} />
              </span>
              <span style={{ fontSize: 12.5, letterSpacing: "-.01em", color: "rgba(255,255,255,.5)" }}>
                made with <b style={{ fontWeight: 700, color: "rgba(255,255,255,.92)" }}>Trips<span style={{ color: A }}>Reel</span></b>
              </span>
            </div>
          </Link>
        </div>

        {/* fallback share sheet — only where the OS sheet isn't available (mostly desktop) */}
        {sheet && (
          <div onClick={() => setSheet(false)} style={{ position: "absolute", inset: 0, zIndex: 5, background: "rgba(4,6,9,.6)", backdropFilter: "blur(6px)", display: "flex", alignItems: "flex-end" }}>
            <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", background: "#0e1116", borderRadius: "18px 18px 0 0", border: "1px solid rgba(255,255,255,.1)", padding: "16px 16px calc(18px + env(safe-area-inset-bottom))" }}>
              <div style={{ width: 34, height: 4, borderRadius: 99, background: "rgba(255,255,255,.18)", margin: "0 auto 14px" }} />
              <div style={{ fontSize: 13.5, fontWeight: 700, color: "#fff", marginBottom: 12 }}>Share this reel</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 8 }}>
                {targets.map((t) => (
                  <a key={t.k} href={t.href} target="_blank" rel="noopener" style={{ textDecoration: "none", textAlign: "center", padding: "12px 4px", borderRadius: 12, background: t.bg, color: t.fg, fontSize: 11.5, fontWeight: 700 }}>{t.k}</a>
                ))}
              </div>
              <div onClick={copy} style={{ marginTop: 10, textAlign: "center", padding: "12px 14px", borderRadius: 12, fontSize: 12.5, fontWeight: 600, color: copied ? "#04221d" : "#fff", background: copied ? A : "rgba(255,255,255,.07)", border: "1px solid rgba(255,255,255,.14)", cursor: "pointer" }}>
                {copied ? "✓ Link copied" : "Copy link"}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
