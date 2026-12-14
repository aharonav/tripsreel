"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, claimLastJob } from "@/lib/api";
import { looksLikeZip } from "@/lib/zip";
import { ResumeReel } from "./ResumeReel";
import { LengthPicker } from "./LengthPicker";

const A = "#5CE6C0", GREEN = "#25D366";

const WA = ({ size = 16, color = "currentColor" }: { size?: number; color?: string }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={color} style={{ flex: "none" }} aria-hidden>
    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51l-.57-.01c-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.71.306 1.263.489 1.695.625.712.227 1.36.195 1.872.118.571-.085 1.758-.719 2.006-1.413.247-.694.247-1.289.173-1.413-.074-.124-.272-.198-.57-.347M12.05 21.785h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.885-9.885 9.885M20.52 3.449C18.24 1.245 15.24 0 12.045 0 5.463 0 .103 5.36.1 11.948c0 2.096.547 4.142 1.588 5.945L0 24l6.335-1.652a11.93 11.93 0 005.71 1.448h.005c6.582 0 11.946-5.361 11.949-11.949 0-3.192-1.243-6.192-3.503-8.398" />
  </svg>
);

// Chat lines over the sample reel — the differentiator: the chat writes the captions. THREE, each
// in its own spot over the PICTURE (never in the text column — parked above the headline, one bubble
// read as part of the title and crowded the controls). They come and go with a gap between, the
// way messages land in a real chat, instead of one box that never leaves. `side: "right"` is drawn
// as a sent (green) message, like the reel itself does; positions stay between 13% and 40% of the
// screen so they sit on the video on every phone, above where it fades into the text.
const CAPTIONS = [
  { from: "Maya", cap: "we are actually doing this 🛫", side: "left", top: "15%" },
  { from: "", cap: "best sunset of the year 🌅", side: "right", top: "31%" },
  { from: "Sam", cap: "send me ALL the pics", side: "left", top: "24%" },
] as const;

// S1 — the immersive mobile start (TripsReel.dc.html). Full-screen on phones only; desktop shows
// the marketing landing behind it. Reuses the real upload logic (chunked .zip / photos → /create).
export function MobileStart({ note }: { note?: string }) {
  const router = useRouter();
  // PHOTOS FIRST. Exporting a WhatsApp chat is a five-tap detour through another app, and it was
  // the first thing we asked of someone who had just arrived — while the thing they actually have,
  // a camera roll full of the trip, sat behind a second tab. The chat import is the differentiator
  // (it writes the captions) but it cannot be the toll gate. It stays, one tap away, labelled.
  const [mode, setMode] = useState<"zip" | "photos">("photos");
  const [pct, setPct] = useState<number | null>(null);
  const [count, setCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);   // upload done, navigating to the reel screen
  const [plat, setPlat] = useState<"android" | "ios" | "desktop" | null>(null);
  // The phone's language — the picker's menus follow it, so the WhatsApp hint names them both ways.
  const [hebrew, setHebrew] = useState(false);
  useEffect(() => { setHebrew(/^(he|iw)\b/i.test(navigator.language || "")); }, []);
  const [capI, setCapI] = useState(0);
  // LENGTH UP FRONT (design canvas S1). It has to be decided here rather than in the editor: it
  // sizes the AI's pre-pick, and the shots picker opens seconds after the upload already filled.
  const [length, setLength] = useState(30);
  const busy = pct !== null;
  const isZip = mode === "zip";

  // Mobile Safari often reports NO granular upload progress — it stays at 0 until a whole 16MB part
  // finishes, then jumps (~13% on a big trip). That reads as "stuck at 0, then a leap". So show a
  // gentle creep that fills the dead air, but keep it HONEST: never let the display run more than one
  // part (~15%) ahead of the last real measurement, and never claim to be done. Real progress from
  // the XHR wins immediately (onUpProgress raises the floor, the creep only fills gaps).
  // Keep the screen awake while the file transfers. A phone locking itself mid-upload suspends
  // the tab and the transfer dies with it (the job row is then stranded at `uploaded` and the
  // user comes back to nothing). Released as soon as the upload ends, and re-acquired if the user
  // comes back to the tab while still uploading.
  const wakeLock = useRef<{ release: () => Promise<void> } | null>(null);
  const keepAwake = async (on: boolean) => {
    try {
      const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
      if (on) { if (!wakeLock.current && nav.wakeLock) wakeLock.current = await nav.wakeLock.request("screen"); }
      else { await wakeLock.current?.release(); wakeLock.current = null; }
    } catch { /* unsupported or denied — the upload still runs, just without the guarantee */ }
  };
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === "visible" && pct !== null) keepAwake(true); };
    document.addEventListener("visibilitychange", onVis);
    return () => { document.removeEventListener("visibilitychange", onVis); keepAwake(false); };
  }, [pct]);

  const realPct = useRef(0);
  const onUpProgress = (p: number) => { realPct.current = Math.max(realPct.current, p); setPct((cur) => Math.max(cur ?? 0, p)); };
  useEffect(() => {
    if (pct === null || starting) return;
    const id = setInterval(() => setPct((p) => {
      if (p === null) return p;
      const ceil = Math.min(95, realPct.current + 15);   // at most ~one part ahead of reality
      return p < ceil ? +(p + Math.max(0.5, (ceil - p) * 0.08)).toFixed(1) : p;
    }), 200);
    return () => clearInterval(id);
  }, [pct === null, starting]);

  useEffect(() => {
    const ua = navigator.userAgent || "";
    setPlat(/android/i.test(ua) ? "android" : /iphone|ipad|ipod/i.test(ua) ? "ios" : "desktop");
    // Warm the /create route now, so the jump to the generating screen after upload is instant
    // instead of a cold client navigation (the "switch was slow" gap).
    router.prefetch("/create");
  }, [router]);
  // Show ~2.6s, hide ~1s, move on to the next spot.
  const [capOn, setCapOn] = useState(false);
  useEffect(() => {
    let alive = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const cycle = (i: number) => {
      if (!alive) return;
      setCapI(i); setCapOn(true);
      timers.push(setTimeout(() => alive && setCapOn(false), 2600));
      timers.push(setTimeout(() => cycle((i + 1) % CAPTIONS.length), 3600));
    };
    timers.push(setTimeout(() => cycle(0), 900));
    return () => { alive = false; timers.forEach(clearTimeout); };
  }, []);

  async function handleZip(file: File) {
    setError(null); setCount(0); realPct.current = 0; setPct(0); keepAwake(true);
    // Reject a non-zip HERE, by MAGIC BYTES (name/MIME are unreliable on iOS — a real export can
    // arrive as "application/octet-stream" with no extension). R2 accepts any bytes, so without this
    // a wrong file uploads happily and the job dies in the pipeline minutes later saying nothing.
    if (!(await looksLikeZip(file))) {
      setError("That doesn't look like a chat export. In WhatsApp: open the chat → Export Chat → Include media, then pick the .zip file it creates.");
      setPct(null);
      return;
    }
    try {
      let job_id: string;
      if (file.size > 20 * 1024 * 1024) {
        job_id = await api.uploadZipMultipart(file, onUpProgress, length);
      } else {
        const created = await api.createUpload(length);
        claimLastJob(created.job_id);
        let lastErr: unknown = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try { realPct.current = 0; setPct(0); await api.putToS3WithProgress(created.upload_url, file, "application/zip", onUpProgress); lastErr = null; break; }
          catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 900)); }
        }
        if (lastErr) throw lastErr;
        job_id = created.job_id;
      }
      setStarting(true);   // upload's done — show "Starting…" instead of a stale 100% during the nav
      keepAwake(false);
      router.push(`/create?job=${job_id}`);
    } catch (e) {
      keepAwake(false);
      setError(`${e instanceof Error ? e.message : "upload failed"} — please try again. Keep this screen open while it uploads.`);
      setPct(null); setStarting(false);
    }
  }
  async function handlePhotos(files: File[]) {
    const pics = files.filter((f) => f.type.startsWith("image/") || f.type.startsWith("video/") || /\.(jpe?g|png|heic|webp|mp4|mov)$/i.test(f.name));
    if (!pics.length) { setError("Pick some photos or videos."); return; }
    setError(null); setCount(pics.length); realPct.current = 0; setPct(0); keepAwake(true);
    try {
      const { job_id, uploads } = await api.createPhotosUpload(pics.map((f) => f.name), length);
      claimLastJob(job_id);
      // PARALLEL, WITH A TIMEOUT, AND ONE BAD FILE CAN'T SINK THE REST. This used to be one PUT at
      // a time with no timeout on the request — a real 48-photo trip stalled on file #22, the
      // await never resolved, and the screen sat on "Uploading…" forever with nothing to click and
      // no way to know anything was wrong. Four at once finishes faster (done before a phone
      // screen-locks and Android throttles the background tab), each file gets one retry, and a
      // handful of failures no longer costs the whole trip — the reel is built from what arrived.
      const { succeeded, failed } = await api.putAllToS3(
        uploads, (name) => pics.find((x) => x.name === name),
        { concurrency: 4, onProgress: (done, total) => onUpProgress(Math.round((done / total) * 100)) },
      );
      if (!succeeded.length) throw new Error("None of your photos made it — check your connection and try again");
      // A partial batch still makes a real reel — proceed with what landed rather than losing all
      // of it to a few bad connections. (This screen is about to unmount for /create, so there's
      // nowhere honest to show a "N didn't make it" note here; the picker's own count is the truth.)
      if (failed.length) console.warn(`${failed.length}/${uploads.length} photos failed to upload`, failed);
      setStarting(true);
      keepAwake(false);
      router.push(`/create?job=${job_id}`);
    } catch (e) {
      keepAwake(false);
      setError(`${e instanceof Error ? e.message : "upload failed"} — please try again. Keep this screen open while it uploads.`);
      setPct(null); setStarting(false);
    }
  }

  // The main button. Tap highlight off and text unselectable: on Android a tapped <label> flashed a
  // blue box and a long-press selected its text — that's what made it look off on the phone.
  const primaryBtn: React.CSSProperties = { cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 9, textAlign: "center", fontWeight: 700, fontSize: 15, padding: 15, borderRadius: 14, whiteSpace: "nowrap", color: "#04221d", background: "linear-gradient(135deg,#5CE6C0,#56D6F5)", boxShadow: "0 10px 32px rgba(92,230,192,.3)", WebkitTapHighlightColor: "transparent", userSelect: "none", WebkitUserSelect: "none" };
  const steps = plat === "ios"
    ? ["WhatsApp → open chat → Export Chat → Include media", "Tap Save to Files", "Come back → Select chat file → pick it"]
    : plat === "desktop"
    ? ["On your phone: WhatsApp → chat → Export → Include media", "Send the .zip to this computer", "Select .zip file below (or drag it here)"]
    : ["WhatsApp → group → ⋮ → More → Export chat → Include media", "Save it to Drive or Files", "Come back → Select chat file → pick it"];
  const ssc = CAPTIONS[capI];

  return (
    <div className="mobile-start" style={{ position: "fixed", inset: 0, zIndex: 60, background: "#07080a", justifyContent: "center" }}>
      <div style={{ position: "relative", width: "100%", maxWidth: 480, height: "100dvh", overflow: "hidden", display: "flex", flexDirection: "column" }}>

        {/* SAMPLE REEL, FADED OUT BEFORE ITS OWN CAPTIONS. demo-reel.mp4 is a real rendered reel,
            so it carries its own WhatsApp bubbles burned in at 72–84% of its height — and this
            screen draws a live bubble of its own above the headline. Full-bleed, the burned-in
            set landed right on the headline and buttons: two chats at once, and the lower one
            fighting the text. So the video is laid out at its own 9:16 from the top and masked to
            nothing by 70% of ITS height — relative to the video, not the phone, so the bubbles
            are gone on every screen shape. (The desktop page shows the same file raw in a phone
            frame with no overlay; there the burned-in bubbles are the point, so the file itself
            is left alone.) */}
        <div style={{ position: "absolute", inset: 0, background: "#07080a" }}>
          <video src="/demo-reel.mp4" poster="/demo-poster.jpg" autoPlay muted loop playsInline
            style={{ position: "absolute", top: 0, left: 0, width: "100%", aspectRatio: "9 / 16", objectFit: "cover",
              WebkitMaskImage: "linear-gradient(180deg,#000 52%,transparent 69%)",
              maskImage: "linear-gradient(180deg,#000 52%,transparent 69%)" }} />
        </div>
        <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg,rgba(5,6,8,.78) 0%,rgba(5,6,8,.18) 22%,rgba(5,6,8,.05) 42%,rgba(5,6,8,.62) 66%,rgba(5,6,8,.97) 88%)", pointerEvents: "none" }} />

        {/* top: brand + sample chip */}
        <div style={{ position: "relative", zIndex: 2, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "calc(14px + env(safe-area-inset-top)) 20px 0" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <div style={{ width: 24, height: 24, borderRadius: 7, background: "linear-gradient(135deg,#5CE6C0,#56D6F5)", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <span style={{ width: 0, height: 0, borderLeft: "6px solid #04221d", borderTop: "4.5px solid transparent", borderBottom: "4.5px solid transparent", marginLeft: 2 }} />
            </div>
            <span style={{ fontWeight: 700, fontSize: 15.5, letterSpacing: "-.02em", color: "#fff" }}>Trips<span style={{ color: A }}>Reel</span></span>
          </div>
          {/* One slot, two meanings: first visit → "this is a sample"; returning → YOUR library.
              ResumeReel decides, because only it knows whether the ACCOUNT has reels too. */}
          <ResumeReel fallback={
            <div style={{ display: "flex", alignItems: "center", gap: 6, fontFamily: "var(--mono)", fontSize: 9.5, color: "rgba(255,255,255,.75)", background: "rgba(0,0,0,.35)", backdropFilter: "blur(8px)", padding: "5px 10px", borderRadius: 99 }}>
              <span style={{ width: 5, height: 5, borderRadius: "50%", background: A, animation: "tr-pulse 1.4s infinite" }} />SAMPLE REEL
            </div>
          } />
        </div>

        {/* the chat bubble, over the picture — see CAPTIONS */}
        <div data-testid="sample-bubble" aria-hidden
          style={{
            position: "absolute", zIndex: 2, top: ssc.top, maxWidth: "72%",
            ...(ssc.side === "right" ? { right: 20 } : { left: 20 }),
            opacity: capOn ? 1 : 0, transform: capOn ? "translateY(0)" : "translateY(8px)",
            transition: "opacity .45s ease, transform .45s ease", pointerEvents: "none",
            padding: "7px 11px", backdropFilter: "blur(10px)",
            ...(ssc.side === "right"
              ? { background: "rgba(0,92,75,.88)", borderRadius: "14px 14px 4px 14px" }
              : { background: "rgba(10,12,15,.72)", border: "1px solid rgba(255,255,255,.09)", borderRadius: "14px 14px 14px 4px" }),
          }}>
          {ssc.from && <div style={{ fontSize: 10, color: A, fontWeight: 600, marginBottom: 1 }}>{ssc.from}</div>}
          <div style={{ fontSize: 12.5, color: "#f2f3f5", lineHeight: 1.35 }}>{ssc.cap}</div>
        </div>

        {/* headline */}
        <div style={{ position: "relative", zIndex: 2, flex: 1, display: "flex", flexDirection: "column", justifyContent: "flex-end", padding: "0 20px" }}>
          {note && <div style={{ marginBottom: 12, padding: "10px 12px", borderRadius: 12, fontSize: 12, lineHeight: 1.4, color: "#ffd9a8", background: "rgba(255,170,80,.12)", border: "1px solid rgba(255,170,80,.25)", backdropFilter: "blur(8px)" }}>{note}</div>}
          <h1 style={{ fontSize: 27, lineHeight: 1.12, fontWeight: 700, letterSpacing: "-.03em", margin: "0 0 5px", color: "#fff", textShadow: "0 2px 20px rgba(0,0,0,.5)" }}>Your group&apos;s trip,<br />cut like a movie.</h1>
          <div style={{ height: 16 }} />
        </div>

        {/* bottom controls */}
        <div style={{ position: "relative", zIndex: 2, flex: "none", padding: "0 20px calc(16px + env(safe-area-inset-bottom))" }}>
          {/* How long the reel runs — chosen before the upload, the way Instagram asks for a format
              first. It decides how many shots get pre-picked, so the picker can open already filled. */}
          {!busy && (
            <div style={{ marginBottom: 14 }}><LengthPicker value={length} onChange={setLength} /></div>
          )}

          {busy ? (
            <div style={{ minHeight: 64, marginBottom: 11, display: "flex", flexDirection: "column", justifyContent: "center", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontSize: 12.5, fontWeight: 600, color: "#fff" }}>{starting ? "Starting your reel…" : isZip ? "Uploading your trip" : `Uploading ${count} photos`}</span>
                <span style={{ fontFamily: "var(--mono)", fontSize: 11, color: A }}>{starting ? "" : `${pct}%`}</span>
              </div>
              <div style={{ fontSize: 10.5, color: starting ? A : "rgba(255,255,255,.55)", lineHeight: 1.4 }}>
                {starting
                  ? "Done uploading — you can leave the app now, we'll ping you when it's ready."
                  : "Keep this screen open until the upload finishes — after that you're free to switch apps."}
              </div>
              <div style={{ height: 4, borderRadius: 99, background: "rgba(255,255,255,.14)", overflow: "hidden" }}>
                {/* On upload the bar tracks %; once starting, it runs an indeterminate shimmer so the
                    handoff to the generating screen never shows a frozen 100%. */}
                <div style={{ height: "100%", borderRadius: 99, background: "linear-gradient(90deg,#5CE6C0,#56D6F5)", width: starting ? "100%" : `${pct}%`, transition: "width .15s", animation: starting ? "tr-pulse 1.1s ease-in-out infinite" : undefined }} />
              </div>
            </div>
          ) : (
            <div>
              {/* Only the chat path needs instructions (it's a detour through WhatsApp). "Add trip
                  photos" explains itself — a paragraph restating it was just more text to read. */}
              {isZip && (
              <div style={{ marginBottom: 11 }}>
                {(
                  <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                    {steps.map((t, i) => (
                      <div key={i} style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                        <span style={{ flex: "none", fontFamily: "var(--mono)", fontSize: 9, color: A, width: 14 }}>{String(i + 1).padStart(2, "0")}</span>
                        <span style={{ fontSize: 11.5, color: "rgba(255,255,255,.72)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{t}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              )}
              {/* ANDROID PHOTOS. One button: Google's photo picker. Trip photos received in WhatsApp
                  live under its COLLECTIONS tab (a WhatsApp folder — confirmed on a real phone), but
                  nothing in the picker says so, and a website can't open it there. So we say it,
                  before the tap. Older phones without that picker get a chooser instead (seen on a
                  Samsung: Camera / Files / My Files) — "Files" is the easy one: Images → WhatsApp
                  Images, and it can keep the folder as a favourite. Menu names follow the
                  phone's language, so Hebrew phones get the Hebrew labels alongside. */}
              {!isZip && plat === "android" ? (
                <>
                  <label data-testid="pick-photos" style={primaryBtn}>
                    Add trip photos
                    <input type="file" accept="image/*" multiple hidden onChange={(e) => handlePhotos(Array.from(e.target.files || []))} />
                  </label>
                  <div data-testid="whatsapp-hint" style={{ textAlign: "center", marginTop: 10, lineHeight: 1.5 }}>
                    <div style={{ fontSize: 12, color: "rgba(255,255,255,.72)" }}>
                      <WA size={12} color="rgba(255,255,255,.72)" /> WhatsApp photos: <b style={{ color: A, fontWeight: 600 }}>Collections{hebrew ? " (אוספים)" : ""} → WhatsApp</b>
                    </div>
                    <div style={{ fontSize: 10.5, color: "rgba(255,255,255,.42)" }}>
                      older phones: Files{hebrew ? " (קבצים)" : ""} → Images → WhatsApp Images
                    </div>
                  </div>
                </>
              ) : (
              <label
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => { e.preventDefault(); const fs = Array.from(e.dataTransfer.files || []); if (isZip) { const z = fs.find((f) => f.name.toLowerCase().endsWith(".zip")); if (z) handleZip(z); } else handlePhotos(fs); }}
                style={primaryBtn}
              >
                {isZip ? (plat === "desktop" ? "Upload the .zip" : "Select chat file") : "Add trip photos"}
                {isZip
                  ? <input type="file" accept=".zip,application/zip,application/x-zip-compressed,application/octet-stream,multipart/x-zip" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) handleZip(f); }} />
                  : <input type="file" accept="image/*" multiple hidden onChange={(e) => handlePhotos(Array.from(e.target.files || []))} />}
              </label>
              )}
            </div>
          )}

          {error && <p style={{ color: "#ff6b6b", fontSize: 12, textAlign: "center", margin: "10px 0 0" }}>{error}</p>}

          {/* THE FULL CHAT EXPORT, demoted to a link. Photos + a few pasted messages (offered in the
              wizard) is the main path now: a stranger's app asking for a group's whole history,
              other people's messages included, is the biggest ask on the page. Still here for
              anyone who wants the richest reel. */}
          {!busy && (
            <div data-testid="chat-export-link" onClick={() => setMode(isZip ? "photos" : "zip")}
              style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, marginTop: 12, fontSize: 11.5, color: "rgba(255,255,255,.5)", cursor: "pointer", WebkitTapHighlightColor: "transparent", userSelect: "none" }}>
              {isZip
                ? <>← Back to <span style={{ color: A, fontWeight: 600 }}>trip photos</span></>
                : <><WA size={12} color="rgba(255,255,255,.5)" /> Have a <span style={{ color: A, fontWeight: 600 }}>WhatsApp chat export</span>?</>}
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 7, marginTop: 10, fontFamily: "var(--mono)", fontSize: 9.5, color: "rgba(255,255,255,.4)" }}>
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="4" y="11" width="16" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
            private · photos deleted after 14 days
          </div>
        </div>
      </div>
    </div>
  );
}
