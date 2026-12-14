"use client";
// THE REEL — where you land, watch, and act. It replaces the old "export" page: unlocking,
// downloading and sharing are things you do TO the reel, not a separate destination you navigate
// to and back from. Same immersive treatment as the shared clip page (full-bleed 9:16 over a
// blurred fill of itself), with transparent actions floating over the film.
//
// Everything visible is driven by one thing — the job's state — so there is never a screen to
// choose: not paid → Unlock; paying → waiting; paid → Download; re-cutting → progress.
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { api } from "@/lib/api";
import { useReelSound } from "@/lib/useReelSound";
import { SoundButton } from "./SoundButton";
import { useJobProgress } from "@/lib/useJobProgress";
import type { Job, FilmData } from "@/lib/types";

// The live player pulls in @remotion/player + the engine's composition — browser-only, loaded on
// demand so the reel page's first paint doesn't carry it.
const LiveFilm = dynamic(() => import("./LiveFilm").then((m) => m.LiveFilm), { ssr: false });

const A = "#5CE6C0";
// Measured on this box: a 90s HD render takes ~110s. Used only to pace the wait honestly — the
// bar never completes on its own, the arriving file completes it.

export function ReelView({ jobId, job, previewUrl, priceLabel, quality, setQuality, updating, updatingLabel, queued, updatingError, onDismissError, onEdit, onReels, preparing, film, previewThumbs }: {
  jobId: string; job: Job | null;
  previewUrl: string | null;
  priceLabel: string;
  quality: string; setQuality: (q: string) => void;
  updating: boolean; updatingLabel?: string | null;
  /** Another update is parked behind this one. */
  queued?: boolean;
  updatingError?: string | null; onDismissError?: () => void;
  onEdit: () => void;
  onReels: () => void;
  /** The FIRST cut is still being made — there is no film yet, so this page IS the wait. */
  preparing?: boolean;
  /** The compiled cut to play LIVE (in place of the mp4) — set by CreateFlow when the cut is ready
   *  before the mp4 is, or newer than it. Null = play the mp4 as usual. */
  film?: FilmData | null;
  /** The shots it is being made from, to look at while it runs. */
  previewThumbs?: string[];
}) {
  const [busy, setBusy] = useState(false);
  const [awaiting, setAwaiting] = useState(false);
  const [checkoutUrl, setCheckoutUrl] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [liveJob, setLiveJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState<null | "checking" | "not-yet">(null);   // the "I've paid" tap
  const videoRef = useRef<HTMLVideoElement>(null);
  const [slide, setSlide] = useState(0);   // which chosen shot is showing during the wait

  const j = liveJob ?? job;
  const isPaid = j?.state === "paid" || j?.state === "rendered";
  const ready = j?.state === "rendered" && !!j?.download_url;
  const src = previewUrl ?? j?.preview_url ?? null;
  const link = typeof window !== "undefined" ? `${location.origin}/clip/${jobId}` : "";
  // Sound on by default (falls back to muted where the browser blocks it) — see useReelSound.
  const { muted, blocked, playing, setPlaying, toggleSound, tapVideo } = useReelSound(videoRef, src);

  // WHILE THE FIRST CUT IS BEING MADE the page shows the shots it is cutting, one at a time —
  // the user's own trip, not a spinner on an empty screen.
  const prog = useJobProgress(jobId, !!preparing);
  // The live player must start silent (autoplay rules); its own sound toggle.
  const [liveMuted, setLiveMuted] = useState(true);
  useEffect(() => {
    if (!preparing || !previewThumbs?.length) return;
    const id = setInterval(() => setSlide((i) => (i + 1) % previewThumbs.length), 2600);
    return () => clearInterval(id);
  }, [preparing, previewThumbs?.length]);

  // Poll only while something is actually changing: waiting for the payment, or waiting for the
  // HD render after it. Never while simply watching — a re-signed URL would reload the <video>.
  useEffect(() => {
    if (ready || !jobId || (!awaiting && !isPaid)) return;
    const id = setInterval(() => { api.getJob(jobId).then(setLiveJob).catch(() => {}); }, 3000);
    return () => clearInterval(id);
  }, [awaiting, isPaid, ready, jobId]);

  async function pay() {
    setError(null); setBusy(true);
    try {
      try { localStorage.setItem("tr_paid_job", jobId); } catch { /* private mode */ }
      const { checkout_url } = await api.checkout(jobId);
      setCheckoutUrl(checkout_url);
      const w = window.open(checkout_url, "_blank");
      if (!w) { window.location.href = checkout_url; return; }   // popup blocked → same tab
      setAwaiting(true); setBusy(false);
    } catch { setError("Checkout isn’t available yet — please try again shortly."); setBusy(false); }
  }

  // TWO SEPARATE ACTIONS once it's paid. "Download HD" is a plain save — it used to open the share
  // sheet first, so the one button did two jobs and neither was obvious. SHARE sends the HD FILE
  // through the share sheet (straight into WhatsApp / Instagram) once it exists; before that it
  // shares the link, so sharing is unlocked the moment the payment lands — not two minutes later.
  function download() {
    const url = j?.download_url; if (!url) return;
    try { const a = document.createElement("a"); a.href = url; a.download = "tripsreel.mp4"; document.body.appendChild(a); a.click(); a.remove(); } catch { /* */ }
  }
  async function shareHd(): Promise<boolean> {
    const url = j?.download_url; if (!url) return false;
    const nav = navigator as Navigator & { canShare?: (d?: unknown) => boolean };
    if (!nav.canShare) return false;
    setSaving(true);
    try {
      const blob = await (await fetch(url)).blob();
      const file = new File([blob], "tripsreel.mp4", { type: "video/mp4" });
      if (!nav.canShare({ files: [file] })) return false;
      await navigator.share({ files: [file], title: "My TripsReel" });
      return true;
    } catch (e) {
      return e instanceof DOMException && e.name === "AbortError";   // dismissed the sheet = handled
    } finally { setSaving(false); }
  }

  async function share() {
    if (ready && (await shareHd())) return;
    const nav = navigator as Navigator & { share?: (d: { title?: string; text?: string; url?: string }) => Promise<void> };
    if (nav.share) { try { await nav.share({ title: "Our trip 🎬", text: "Look what our trip turned into", url: link }); } catch { /* dismissed */ } return; }
    setSheet(true);
  }
  const copy = async () => {
    try { await navigator.clipboard?.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* denied */ }
  };

  const msg = encodeURIComponent(`Look what our trip turned into 🎬 ${link}`);
  const targets = [
    { k: "WhatsApp", href: `https://wa.me/?text=${msg}`, bg: "#25D366", fg: "#04221d" },
    { k: "Telegram", href: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent("Look what our trip turned into 🎬")}`, bg: "#2AABEE", fg: "#04221d" },
    { k: "X", href: `https://twitter.com/intent/tweet?text=${msg}`, bg: "rgba(255,255,255,.12)", fg: "#fff" },
    { k: "Email", href: `mailto:?subject=${encodeURIComponent("Our trip, cut like a movie")}&body=${msg}`, bg: "rgba(255,255,255,.12)", fg: "#fff" },
  ];

  const glass: React.CSSProperties = { display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 8, padding: "12px 20px", borderRadius: 999, fontSize: 13.5, fontWeight: 600, color: "#fff", background: "rgba(255,255,255,.13)", border: "1px solid rgba(255,255,255,.22)", backdropFilter: "blur(14px)", cursor: "pointer", whiteSpace: "nowrap" };
  const primary: React.CSSProperties = { ...glass, color: "#04221d", background: `linear-gradient(135deg,${A},#56D6F5)`, border: "none", fontWeight: 700, fontSize: 14.5, padding: "14px 26px", boxShadow: "0 10px 30px rgba(92,230,192,.32)" };

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 60, background: "#07080a", display: "flex", justifyContent: "center" }}>
      <div style={{ position: "relative", width: "100%", maxWidth: 480, height: "100dvh", overflow: "hidden", display: "flex", flexDirection: "column" }}>

        {/* the film */}
        <div onClick={tapVideo} style={{ position: "absolute", inset: 0, background: "#050608", overflow: "hidden", cursor: "pointer" }}>
          {film && (
            <div onClick={(e) => e.stopPropagation()} style={{ position: "absolute", inset: 0 }}>
              <LiveFilm data={film} muted={liveMuted} onPlayingChange={setPlaying} />
            </div>
          )}
          {src && !film && (
            <div key={src} style={{ position: "absolute", inset: 0, transition: "opacity .3s", opacity: updating ? 0.5 : 1 }}>
              <video src={src} autoPlay muted loop playsInline aria-hidden
                style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", filter: "blur(30px) brightness(.45)", transform: "scale(1.12)" }} />
              <video ref={videoRef} src={src} autoPlay loop playsInline
                onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
                style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain" }} />
            </div>
          )}
          {!src && !film && preparing && !!previewThumbs?.length && (
            <div key={slide} style={{ position: "absolute", inset: 0, animation: "tr-fade .6s ease" }}>
              {/* One sharp, full-frame photo — the trip, not a texture. (Layering it over a blurred
                  copy of itself, which is right for the 9:16 FILM, just turned these into mud.) */}
              <img src={previewThumbs[slide]} alt=""
                style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
              <div style={{ position: "absolute", inset: 0, background: "rgba(5,6,8,.42)" }} />
            </div>
          )}
          {src && !film && !playing && !updating && (
            <div style={{ position: "absolute", top: "50%", left: "50%", transform: "translate(-50%,-50%)", width: 56, height: 56, borderRadius: "50%", background: "rgba(0,0,0,.45)", backdropFilter: "blur(8px)", display: "flex", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
              <span style={{ width: 0, height: 0, borderLeft: "16px solid #fff", borderTop: "10px solid transparent", borderBottom: "10px solid transparent", marginLeft: 4 }} />
            </div>
          )}
        </div>
        <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg,rgba(5,6,8,.62) 0%,rgba(5,6,8,.06) 20%,rgba(5,6,8,.03) 42%,rgba(5,6,8,.74) 74%,rgba(5,6,8,.97) 100%)", pointerEvents: "none" }} />

        {/* top: back to your reels · sound */}
        <div style={{ position: "relative", zIndex: 2, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "calc(14px + env(safe-area-inset-top)) 18px 0" }}>
          <div onClick={onReels} aria-label="Your reels" style={{ width: 34, height: 34, borderRadius: "50%", background: "rgba(0,0,0,.4)", backdropFilter: "blur(8px)", border: "1px solid rgba(255,255,255,.15)", display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontSize: 17, cursor: "pointer" }}>‹</div>
          {film
            ? <SoundButton muted={liveMuted} blocked={false} onToggle={() => setLiveMuted((m) => !m)} />
            : src && !updating && <SoundButton muted={muted} blocked={blocked} onToggle={toggleSound} />}
        </div>

        {/* actions */}
        <div style={{ position: "relative", zIndex: 2, flex: 1, display: "flex", flexDirection: "column", justifyContent: "flex-end", alignItems: "center", gap: 10, padding: "0 18px calc(18px + env(safe-area-inset-bottom))" }}>
          {error && <div style={{ fontSize: 12, color: "#ff8080" }}>{error}</div>}

          {/* THE WAIT FOR A RE-CUT — one line and a bar, down here with the actions. It used to be a
              card floating over the film ("the progress should not be on top of the images"). */}
          {updatingError && !updating && (
            <div data-testid="updating-error" onClick={onDismissError} style={{ width: "100%", maxWidth: 360, background: "rgba(26,10,12,.92)", border: "1px solid rgba(255,107,107,.45)", borderRadius: 12, padding: "10px 12px", cursor: "pointer" }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: "#ff9b9b", marginBottom: 2 }}>That edit didn’t go through</div>
              <div style={{ fontSize: 11.5, color: "rgba(255,255,255,.72)", lineHeight: 1.45 }}>{updatingError}</div>
              <div style={{ fontFamily: "var(--mono)", fontSize: 9.5, color: "rgba(255,255,255,.35)", marginTop: 4 }}>tap to dismiss</div>
            </div>
          )}
          {updating && (
            <div data-testid="updating-pill" style={{ width: "100%", maxWidth: 360 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, fontWeight: 600, color: "#fff", minWidth: 0 }}>
                <span style={{ flex: "none", width: 6, height: 6, borderRadius: "50%", background: A, animation: "tr-pulse 1s infinite" }} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {film ? "This is your new cut — the video file is still rendering" : updatingLabel ? `${updatingLabel}…` : "Updating your cut…"}
                </span>
              </div>
              <div style={{ marginTop: 7, height: 3, borderRadius: 99, background: "rgba(255,255,255,.14)", overflow: "hidden" }}>
                <div style={{ height: "100%", width: "100%", borderRadius: 99, background: "linear-gradient(90deg,rgba(92,230,192,.15),#5CE6C0,#56D6F5,rgba(92,230,192,.15))", backgroundSize: "200% 100%", animation: "tr-shimmer 1.6s linear infinite" }} />
              </div>
              <div style={{ marginTop: 5, fontSize: 10, color: "rgba(255,255,255,.5)" }}>
                {queued ? "Your latest changes are queued — they apply right after this one." : "The file swaps in when it’s ready (~1–2 min) — you can share meanwhile."}
              </div>
            </div>
          )}

          {/* THE WAIT, as the canvas draws it: one line of status, one bar, one line of numbers.
              No card, no checklist — this is a reel being made, not a page of machinery. */}
          {preparing && (
            <div data-testid="making-strip" style={{ width: "100%", maxWidth: 360 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 9 }}>
                <span data-testid="making-label" style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, fontWeight: 600, color: "#fff", minWidth: 0 }}>
                  <span style={{ flex: "none", width: 6, height: 6, borderRadius: "50%", background: A, animation: "tr-pulse 1.2s infinite" }} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{prog.label}</span>
                </span>
                <span style={{ flex: "none", fontFamily: "var(--mono)", fontSize: 11, color: A, marginLeft: 10 }}>{Math.round(prog.pct)}%</span>
              </div>
              <div style={{ height: 4, borderRadius: 99, background: "rgba(255,255,255,.14)", overflow: "hidden", marginBottom: 10 }}>
                <div style={{ height: "100%", borderRadius: 99, width: `${prog.pct}%`, background: "linear-gradient(90deg,#5CE6C0,#56D6F5,#9B8CFF)", backgroundSize: "200% 100%", animation: "tr-shimmer 1.8s linear infinite", transition: "width .25s" }} />
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontFamily: "var(--mono)", fontSize: 9.5, color: "rgba(255,255,255,.5)" }}>
                <span>{prog.stats?.messages?.toLocaleString() ?? "—"} messages</span>
                <span>{prog.stats?.photos ?? "—"} photos</span>
                <span>{prog.stats?.kept ?? "—"} highlights</span>
              </div>
            </div>
          )}

          {/* PRIMARY — whatever this reel needs next */}
          {!preparing && !isPaid && !awaiting && (
            <div data-testid="unlock" onClick={busy ? undefined : pay} style={{ ...primary, opacity: busy ? 0.7 : 1 }}>
              {busy ? "Opening checkout…" : `Unlock & download — ${priceLabel}`}
            </div>
          )}
          {!preparing && !isPaid && awaiting && (
            <>
              <div style={{ ...glass, cursor: "default" }}>
                <span style={{ width: 13, height: 13, border: "2px solid rgba(255,255,255,.25)", borderTopColor: A, borderRadius: "50%", animation: "tr-spin .8s linear infinite" }} />
                Waiting for payment…
              </div>
              {checking === "not-yet" && (
                <div style={{ fontSize: 11, color: "rgba(255,255,255,.65)", textAlign: "center", maxWidth: 280, lineHeight: 1.45 }}>
                  Not through yet — card payments can take a minute to confirm. This unlocks by itself the moment it lands; you don’t have to keep tapping.
                </div>
              )}
              <div style={{ display: "flex", gap: 8 }}>
                {/* A tap that changes nothing on screen reads as a dead button — and this one is
                    pressed by someone who has just parted with money. Show the check happening,
                    and say plainly when the payment simply hasn't reached us yet. */}
                <div data-testid="check-paid" onClick={async () => {
                  if (checking === "checking") return;
                  setChecking("checking");
                  try {
                    const j = await api.getJob(jobId);
                    setLiveJob(j);
                    setChecking(j.state === "paid" || j.state === "rendered" ? null : "not-yet");
                  } catch { setChecking("not-yet"); }
                }} style={{ ...glass, fontSize: 12.5, padding: "10px 16px", opacity: checking === "checking" ? 0.65 : 1 }}>
                  {checking === "checking" ? "Checking…" : "I’ve paid — check now"}
                </div>
                {checkoutUrl && <a href={checkoutUrl} target="_blank" rel="noopener" style={{ ...glass, fontSize: 12.5, padding: "10px 16px", textDecoration: "none", color: A }}>Reopen</a>}
              </div>
            </>
          )}
          {/* PAID: the Unlock button simply BECOMES Download HD. The HD file is pre-rendered while
              they pay (tasks.prerender_hd), so it's normally ready on arrival; if not, the same
              button waits with a spinner — no banner, no progress card. */}
          {isPaid && !ready && (
            <div data-testid="preparing-hd" aria-disabled style={{ ...primary, cursor: "default", opacity: 0.6 }}>
              <span style={{ width: 13, height: 13, border: "2px solid rgba(4,34,29,.3)", borderTopColor: "#04221d", borderRadius: "50%", animation: "tr-spin .8s linear infinite" }} />
              Download HD
            </div>
          )}
          {/* Quality lives WITH the download now — the canvas treats it as a fact of the file you
              take away, not an editing decision. (4K is not rendered yet; it says so.) */}
          {ready && (
            <div style={{ display: "flex", gap: 6 }}>
              {[{ k: "720", l: "720p" }, { k: "1080", l: "1080p" }].map((o) => (
                <div key={o.k} data-testid={`quality-${o.k}`} onClick={() => setQuality(o.k)}
                  style={{ cursor: "pointer", fontFamily: "var(--mono)", fontSize: 10.5, padding: "5px 11px", borderRadius: 99, transition: ".16s",
                    ...(quality === o.k ? { background: "rgba(92,230,192,.14)", border: `1px solid rgba(92,230,192,.45)`, color: A }
                      : { background: "rgba(255,255,255,.05)", border: "1px solid rgba(255,255,255,.1)", color: "rgba(255,255,255,.55)" }) }}>
                  {o.l}
                </div>
              ))}
            </div>
          )}
          {ready && (
            <div data-testid="download" onClick={download} style={primary}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#04221d" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12M7 11l5 5 5-5M5 21h14" /></svg>
              Download HD {quality === "4K" ? "4K" : "1080p"}
            </div>
          )}

          {/* SECONDARY — always available (once there is a film): pass it on, or change the cut */}
          {!preparing && (
          <div style={{ display: "flex", gap: 8 }}>
            <div data-testid="share" onClick={share} style={glass}>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="#fff" aria-hidden>
                <path d="M14 9V5.5c0-.62.73-.95 1.19-.53l7.2 6.5a.7.7 0 0 1 0 1.06l-7.2 6.5c-.46.42-1.19.09-1.19-.53V15.1c-4.63.07-7.86 1.36-10.2 4.2-.42.5-1.23.13-1.13-.52C2.36 12.6 6.6 9.5 14 9z" />
              </svg>
              {saving ? "Preparing…" : ready ? "Share HD" : "Share"}
            </div>
            <div data-testid="edit" onClick={onEdit} style={glass}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>
              Edit
            </div>
          </div>
          )}

          {/* One quiet line explains the state instead of a wall of chips. */}
          {!preparing && (
          <div style={{ fontSize: 10.5, color: "rgba(255,255,255,.42)", textAlign: "center", lineHeight: 1.5 }}>
            {ready ? "Share HD sends the file to WhatsApp or Instagram. This page keeps your reel — come back any time."
              : isPaid ? "Unlocked — your HD file will be ready in a moment."
              : awaiting ? "Pay in the other tab, then come back here — it unlocks by itself."
              : "Free to watch and share. Unlock for the full-HD file, yours to keep."}
          </div>
          )}

          {/* Editing a PAID reel means the HD file is re-made — say so rather than surprising them. */}
          {isPaid && (
            <div style={{ fontSize: 9.5, fontFamily: "var(--mono)", color: "rgba(255,255,255,.3)" }}>editing re-renders your HD (free)</div>
          )}
        </div>

        {/* desktop share fallback */}
        {sheet && (
          <div onClick={() => setSheet(false)} style={{ position: "absolute", inset: 0, zIndex: 5, background: "rgba(4,6,9,.6)", backdropFilter: "blur(6px)", display: "flex", alignItems: "flex-end" }}>
            <div onClick={(e) => e.stopPropagation()} style={{ width: "100%", background: "#0e1116", borderRadius: "18px 18px 0 0", border: "1px solid rgba(255,255,255,.1)", padding: "16px 16px calc(18px + env(safe-area-inset-bottom))" }}>
              <div style={{ width: 34, height: 4, borderRadius: 99, background: "rgba(255,255,255,.18)", margin: "0 auto 14px" }} />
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
