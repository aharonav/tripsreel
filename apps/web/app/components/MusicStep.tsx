"use client";
// S2b — SOUNDTRACK, then create.
//
// The last stop before anything expensive happens. Ported from the design canvas: shots → music →
// create, which is the order Instagram taught everyone and, more usefully here, the order that
// lets every AI call run against choices the user has actually made instead of guesses made before
// they were asked.
//
// "Create my reel" is the button that finally spends money — the brief, the captions, the hero
// pass, the render. Everything before it was free.
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { Track } from "@/lib/types";
import { parsePasted } from "@/lib/pastedChat";
import { PastedMessagesSheet } from "./PastedMessages";

const A = "#5CE6C0";

export function MusicStep({ jobId, shots, lengthSec, busy, blocked, onBack, onCreate, messages, onMessages }: {
  jobId: string;
  shots: number;
  lengthSec: number;
  busy: boolean;
  /** Photos are still being folded into the trip — creating now would cut a reel around ids that
   *  don't exist yet, which is exactly how one user's render died. Say so and wait. */
  blocked?: string | null;
  onBack: () => void;
  onCreate: (choice: { vibe?: string; trackId?: string; customMusic?: string; musicStartSec?: number }) => void;
  /** Pasted group messages (photos reels only — undefined hides the card: a chat export has them all). */
  messages?: string;
  onMessages?: (text: string) => void;
}) {
  const [pasteOpen, setPasteOpen] = useState(false);
  const msgCount = messages ? parsePasted(messages).length : 0;
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  // YOUR OWN TRACK. Same upload the editor uses (POST /music → presigned PUT); select_job fetches it,
  // beat-maps it and cuts the reel to it. Listening plays the LOCAL file — no round trip, and it
  // works the instant it's chosen, before the upload finishes.
  const [mode, setMode] = useState<"list" | "own">("list");
  const [own, setOwn] = useState<{ name: string; url: string; key: string | null } | null>(null);
  const [ownErr, setOwnErr] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);   // a catalog track being previewed
  const [playErr, setPlayErr] = useState<string | null>(null);
  // WHERE YOUR SONG STARTS. The reel plays the track from here (the chorus, usually); ▶ previews
  // from the same point. Duration is read off the local file, so the slider works before upload.
  const [ownDur, setOwnDur] = useState(0);
  const [ownStart, setOwnStart] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  // The object URL outlives `own` updates (the upload finishing re-sets `own` with the SAME url) —
  // revoke it only when a new file replaces it or the screen goes away, never on a state update.
  const urlRef = useRef<string | null>(null);

  useEffect(() => { api.listTracks().then(setTracks).catch(() => setTracks([])); }, []);
  useEffect(() => () => { audioRef.current?.pause(); if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, []);
  useEffect(() => { audioRef.current?.pause(); setPlaying(false); setPreviewId(null); }, [mode]);

  async function pickOwn(file: File) {
    audioRef.current?.pause(); setPlaying(false); setOwnErr(null); setPlayErr(null);
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    const url = URL.createObjectURL(file);
    urlRef.current = url;
    setOwn({ name: file.name, url, key: null });
    setOwnStart(0); setOwnDur(0);
    { const probe = new Audio(url); probe.onloadedmetadata = () => setOwnDur(isFinite(probe.duration) ? probe.duration : 0); }
    setUploading(true);
    try {
      const safe = ("upload-" + file.name).replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.[^.]*$/, "") + ".mp3";
      const { upload_url } = await api.uploadMusic(jobId, safe);
      await api.putToS3(upload_url, file, "audio/mpeg");
      setOwn({ name: file.name, url, key: safe });
      // Beat analysis starts NOW (~20s), while they're still here — Create then finds it cached.
      api.analyzeMusic(jobId, safe).catch(() => {});
    } catch (e) { setOwnErr(e instanceof Error && e.message ? e.message : "upload failed"); }
    finally { setUploading(false); }
  }
  // ▶ on a catalog track — the same one-at-a-time player as the own-track listen.
  function togglePreview(id: string) {
    const a = audioRef.current ?? (audioRef.current = new Audio());
    a.onended = () => { setPreviewId(null); setPlaying(false); };
    if (previewId === id) { a.pause(); setPreviewId(null); return; }
    setPlaying(false);
    a.src = api.trackAudioUrl(id); a.currentTime = 0;
    a.play().then(() => setPreviewId(id)).catch(() => setPreviewId(null));
  }
  function toggleListen() {
    if (!own) return;
    setPreviewId(null);
    if (!audioRef.current) {
      audioRef.current = new Audio();
      audioRef.current.onended = () => setPlaying(false);
    }
    const a = audioRef.current;
    if (playing) { a.pause(); setPlaying(false); return; }
    if (a.src !== own.url) a.src = own.url;
    setPlayErr(null);
    a.currentTime = ownStart;   // preview exactly what the reel will open on
    a.play().then(() => setPlaying(true)).catch(() => setPlayErr("This file can't be played here — try an MP3."));
  }
  const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
  const ownBlocked = mode === "own" && (!own?.key || uploading);

  const seg = (on: boolean): React.CSSProperties => ({
    flex: 1, textAlign: "center", padding: "9px 6px", borderRadius: 9.5, fontSize: 12.5,
    cursor: "pointer", transition: ".16s", whiteSpace: "nowrap",
    ...(on ? { background: "rgba(255,255,255,.92)", color: "#0a0c0f", fontWeight: 700 }
      : { color: "rgba(255,255,255,.6)", fontWeight: 500 }),
  });

  return (
    <div data-testid="music-step" style={{ position: "fixed", inset: 0, zIndex: 60, background: "#0a0c0f", display: "flex", justifyContent: "center" }}>
      <div style={{ width: "100%", maxWidth: 480, height: "100dvh", display: "flex", flexDirection: "column" }}>

        <div style={{ flex: "none", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "calc(16px + env(safe-area-inset-top)) 18px 12px" }}>
          <span onClick={onBack} style={{ fontSize: 13, color: "rgba(255,255,255,.6)", cursor: "pointer" }}>‹ Shots</span>
          <span style={{ fontSize: 14.5, fontWeight: 700, color: "#fff" }}>Soundtrack</span>
          <span style={{ width: 44 }} />
        </div>

        <div style={{ flex: 1, overflow: "hidden", display: "flex", flexDirection: "column", padding: "0 18px" }}>
          <div style={{ display: "flex", gap: 2, background: "rgba(255,255,255,.07)", borderRadius: 11, padding: 2.5, marginBottom: 11, flex: "none" }}>
            <div data-testid="music-mode-list" onClick={() => setMode("list")} style={seg(mode === "list")}>From our list</div>
            <div data-testid="music-mode-own" onClick={() => setMode("own")} style={seg(mode === "own")}>Your own track</div>
          </div>

          {mode === "own" && (
            <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 10 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 10, background: "rgba(255,255,255,.05)", border: "1px solid rgba(255,255,255,.1)", borderRadius: 11, padding: "12px 13px", cursor: uploading ? "default" : "pointer" }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={A} strokeWidth="1.7"><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></svg>
                <span style={{ fontSize: 12.5, color: "#fff", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{own ? own.name : "Choose a song (MP3)…"}</span>
                <span style={{ fontSize: 10, color: A, fontFamily: "var(--mono)", flex: "none" }}>{own ? "change" : "browse"}</span>
                <input data-testid="own-track-input" type="file" accept="audio/*,.mp3" disabled={uploading} hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) pickOwn(f); e.currentTarget.value = ""; }} />
              </label>
              {own && (
                <div style={{ display: "flex", alignItems: "center", gap: 10, background: "rgba(92,230,192,.12)", border: "1px solid rgba(92,230,192,.4)", borderRadius: 11, padding: "10px 12px" }}>
                  <button data-testid="own-track-listen" onClick={toggleListen} aria-label={playing ? "Stop" : "Listen"} style={{ flex: "none", width: 34, height: 34, borderRadius: "50%", border: "none", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", background: playing ? A : "rgba(255,255,255,.12)", color: playing ? "#04221d" : "#fff", padding: 0 }}>
                    {/* real SVGs — the ▶/◼ text glyphs render BLANK on many Android fonts */}
                    {playing
                      ? <svg width="11" height="11" viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8" rx="1.5" fill="currentColor" /></svg>
                      : <svg width="11" height="11" viewBox="0 0 10 10"><path d="M2.5 1.2v7.6L8.6 5z" fill="currentColor" /></svg>}
                  </button>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: ownErr || playErr ? "#ff6b6b" : "#fff" }}>
                    {ownErr ? `Couldn't upload: ${ownErr}` : playErr ? playErr : uploading ? "Uploading…" : playing ? "Playing — tap to stop" : "Ready — tap ▶ to listen"}
                  </span>
                </div>
              )}
              {own && ownDur > 0 && (
                <div data-testid="own-start" style={{ background: "rgba(255,255,255,.05)", border: "1px solid rgba(255,255,255,.1)", borderRadius: 11, padding: "10px 13px 8px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 4 }}>
                    <span style={{ fontSize: 12, color: "#fff", fontWeight: 600 }}>Start the song at</span>
                    <span data-testid="own-start-time" style={{ fontFamily: "var(--mono)", fontSize: 12, color: A }}>{mmss(ownStart)}<span style={{ color: "rgba(255,255,255,.4)" }}> / {mmss(ownDur)}</span></span>
                  </div>
                  <input data-testid="own-start-slider" type="range" min={0} max={Math.max(0, Math.floor(ownDur - 5))} step={0.5} value={ownStart}
                    onChange={(e) => { const t = Number(e.target.value); setOwnStart(t); const a = audioRef.current; if (a && playing) a.currentTime = t; }}
                    style={{ width: "100%", accentColor: A }} />
                  <div style={{ fontSize: 10.5, color: "rgba(255,255,255,.45)", lineHeight: 1.4 }}>Slide to the part you want the reel to open on — the chorus usually works best. ▶ plays from there.</div>
                </div>
              )}
              <div style={{ fontSize: 10.5, color: "rgba(255,255,255,.45)", lineHeight: 1.45, padding: "0 2px" }}>
                We'll find the beat and cut your reel to it. Use a song you have the rights to — a chart track can get your reel muted when you post it.
              </div>
            </div>
          )}

          {mode === "list" && <div className="trs-scroll" style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6, paddingBottom: 8 }}>
            {tracks === null && (
              <div style={{ color: "rgba(255,255,255,.5)", fontSize: 12.5, padding: "10px 2px" }}>
                <span style={{ display: "inline-block", width: 13, height: 13, border: "2px solid rgba(255,255,255,.18)", borderTopColor: A, borderRadius: "50%", animation: "tr-spin .8s linear infinite", verticalAlign: "-2px", marginRight: 8 }} />
                Loading tracks…
              </div>
            )}
            <div data-testid="track-ai" onClick={() => setPicked(null)}
              style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer", borderRadius: 11, padding: "10px 12px", transition: ".16s",
                ...(picked === null
                  ? { background: "rgba(92,230,192,.12)", border: "1px solid rgba(92,230,192,.4)", color: "#fff" }
                  : { background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.07)", color: "rgba(255,255,255,.7)" }) }}>
              <span style={{ flex: "none", width: 6, height: 6, borderRadius: "50%", ...(picked === null ? { background: A, boxShadow: `0 0 8px ${A}` } : { background: "rgba(255,255,255,.2)" }) }} />
              <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 600 }}>Let the AI choose</span>
              <span style={{ flex: "none", fontFamily: "var(--mono)", fontSize: 10, opacity: 0.6 }}>matched to your trip</span>
            </div>
            {(tracks ?? []).map((t) => {
              const on = picked === t.id;
              return (
                <div key={t.id} data-testid="track-row" onClick={() => setPicked(t.id)}
                  style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer", borderRadius: 11, padding: "10px 12px", transition: ".16s",
                    ...(on ? { background: "rgba(92,230,192,.12)", border: "1px solid rgba(92,230,192,.4)", color: "#fff" }
                      : { background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.07)", color: "rgba(255,255,255,.7)" }) }}>
                  <button data-testid="track-preview" onClick={(e) => { e.stopPropagation(); togglePreview(t.id); }} aria-label={previewId === t.id ? "Stop" : `Preview ${t.title}`} style={{ flex: "none", width: 30, height: 30, borderRadius: "50%", border: "none", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", background: previewId === t.id ? A : "rgba(255,255,255,.1)", color: previewId === t.id ? "#04221d" : "#fff", padding: 0 }}>
                    {previewId === t.id
                      ? <svg width="10" height="10" viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8" rx="1.5" fill="currentColor" /></svg>
                      : <svg width="10" height="10" viewBox="0 0 10 10"><path d="M2.5 1.2v7.6L8.6 5z" fill="currentColor" /></svg>}
                  </button>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{t.title}</span>
                  <span style={{ flex: "none", fontFamily: "var(--mono)", fontSize: 10, opacity: 0.6, whiteSpace: "nowrap" }}>{t.style} · {t.bpm}</span>
                </div>
              );
            })}
          </div>}
        </div>

        <div style={{ flex: "none", padding: "12px 18px calc(16px + env(safe-area-inset-bottom))" }}>
          {/* OPTIONAL: a few of the group's messages → captions. The private alternative to
              exporting the whole chat; nothing is sent until Create. */}
          {onMessages && (
            <div data-testid="add-messages" onClick={() => setPasteOpen(true)}
              style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer", borderRadius: 12, padding: "10px 12px", marginBottom: 11,
                ...(msgCount ? { background: "rgba(92,230,192,.1)", border: "1px solid rgba(92,230,192,.35)" } : { background: "rgba(255,255,255,.04)", border: "1px dashed rgba(255,255,255,.18)" }) }}>
              <span style={{ fontSize: 16 }}>💬</span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span style={{ display: "block", fontSize: 12.5, fontWeight: 600, color: "#fff" }}>
                  {msgCount ? `${msgCount} group message${msgCount > 1 ? "s" : ""} added` : "Add the group's best messages"}
                </span>
                <span style={{ display: "block", fontSize: 10.5, color: "rgba(255,255,255,.5)" }}>
                  {msgCount ? "They'll appear as captions · tap to edit" : "Optional — copy a few from WhatsApp, they become captions"}
                </span>
              </span>
              <span style={{ color: A, fontSize: 13 }}>{msgCount ? "Edit" : "＋"}</span>
            </div>
          )}
          <div style={{ textAlign: "center", fontFamily: "var(--mono)", fontSize: 9.5, color: blocked ? A : "rgba(255,255,255,.4)", marginBottom: 9 }}>
            {blocked ?? `${shots} shots · ~${lengthSec}s`}
          </div>
          <div data-testid="create-reel" onClick={() => {
              if (busy || blocked || ownBlocked) return;
              audioRef.current?.pause();
              onCreate(mode === "own" && own?.key ? { vibe: "upload", customMusic: own.key, musicStartSec: ownStart } : picked ? { vibe: "track", trackId: picked } : { vibe: "ai" });
            }}
            style={{ cursor: busy || blocked || ownBlocked ? "default" : "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 8, fontWeight: 700, fontSize: 15, padding: 15, borderRadius: 14, whiteSpace: "nowrap", color: "#04221d", background: `linear-gradient(135deg,${A},#56D6F5)`, boxShadow: "0 10px 32px rgba(92,230,192,.3)", opacity: busy || blocked || ownBlocked ? 0.6 : 1 }}>
            {blocked && <span style={{ width: 13, height: 13, border: "2px solid rgba(4,34,29,.3)", borderTopColor: "#04221d", borderRadius: "50%", animation: "tr-spin .8s linear infinite" }} />}
            {busy ? "Starting…" : blocked ? "Almost ready…" : mode === "own" && !own ? "Choose a song first" : ownBlocked ? "Uploading your song…" : "Create my reel →"}
          </div>
        </div>
      </div>
      {pasteOpen && onMessages && (
        <PastedMessagesSheet initial={messages ?? ""} onClose={() => setPasteOpen(false)}
          onSave={(t) => { onMessages(t); setPasteOpen(false); }} />
      )}
    </div>
  );
}
