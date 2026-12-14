"use client";
// SOUND ON BY DEFAULT — with an honest fallback.
//
// A beat-cut reel without its music isn't the product, so we ASK for sound rather than waiting for
// a tap. But every browser refuses unmuted autoplay unless the document has been "activated" by a
// user gesture, and a refused play() leaves the video PAUSED — a dead black frame, which is far
// worse than silence. So: try unmuted; if the browser says no, immediately fall back to muted
// autoplay and flag `blocked` so the UI can offer the tap.
//
// In practice this splits cleanly. Inside the app you always arrived by tapping something, and
// client-side navigation keeps that activation — so sound just plays. A share link opened cold from
// WhatsApp has no gesture, so it starts muted with "Tap for sound", exactly as before.
//
// The user's own choice outranks both: mute once and every reel after it opens muted (Instagram
// does the same), until they turn it back on.
import { useCallback, useEffect, useState, type RefObject } from "react";

const KEY = "tr-sound";

function prefersSound(): boolean {
  try { return localStorage.getItem(KEY) !== "off"; } catch { return true; }
}
function remember(on: boolean) {
  try { localStorage.setItem(KEY, on ? "on" : "off"); } catch { /* private mode */ }
}

export function useReelSound(videoRef: RefObject<HTMLVideoElement | null>, src: string | null | undefined, opts: {
  /** Ignore the remembered mute: a FRIEND'S link must try sound first no matter what the creator
   *  once chose in their own editor — the stored "off" (muted once in a quiet room) was opening
   *  every shared reel silent, with no "Tap for sound" because the browser hadn't refused anything,
   *  and a tap on the film then PAUSED it instead of unmuting (2026-10-31). */
  alwaysTry?: boolean;
} = {}) {
  const alwaysTry = !!opts.alwaysTry;
  // Start muted: this is also what the server renders, and a hydration mismatch on the <video>
  // would remount it. The effect below flips it within the first frames.
  const [muted, setMuted] = useState(true);
  const [playing, setPlaying] = useState(true);
  const [blocked, setBlocked] = useState(false);   // muted because the BROWSER refused, not the user

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !src) return;
    let cancelled = false;

    const start = async () => {
      if (!alwaysTry && !prefersSound()) { v.muted = true; setMuted(true); setBlocked(false); v.play().catch(() => {}); return; }
      v.muted = false;
      try {
        await v.play();
        if (!cancelled) { setMuted(false); setBlocked(false); }
      } catch {
        if (cancelled) return;
        v.muted = true; setMuted(true); setBlocked(true);
        v.play().catch(() => { /* even muted autoplay can be off (iOS Low Power) — the play overlay covers it */ });
      }
    };

    // readyState 0 means nothing is buffered yet; play() would reject for lack of data rather than
    // for lack of permission, and we'd mistake that for a policy block.
    if (v.readyState >= 1) start();
    else { v.addEventListener("loadedmetadata", start, { once: true }); }
    return () => { cancelled = true; v.removeEventListener("loadedmetadata", start); };
  }, [src, videoRef, alwaysTry]);

  // Explicit control (the top-right button). A deliberate choice is remembered; a browser block is not.
  const setSound = useCallback((on: boolean) => {
    const v = videoRef.current; if (!v) return;
    v.muted = !on; setMuted(!on); setBlocked(false); remember(on);
    if (on) v.play().catch(() => {});
  }, [videoRef]);

  const toggleSound = useCallback(() => setSound(muted), [muted, setSound]);

  // Tapping the film itself: if we're only silent because the browser blocked us, the obvious
  // intent is "let me hear it". Otherwise it's a play/pause, like any video.
  const tapVideo = useCallback(() => {
    const v = videoRef.current; if (!v) return;
    if (blocked) { setSound(true); return; }
    if (v.paused) { v.play().catch(() => {}); setPlaying(true); } else { v.pause(); setPlaying(false); }
  }, [blocked, setSound, videoRef]);

  return { muted, blocked, playing, setPlaying, setSound, toggleSound, tapVideo };
}
