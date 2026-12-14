"use client";
// THE REEL, LIVE — the compiled film played in the browser by @remotion/player, through the SAME
// composition the mp4 renders from (../../../../src/render). The cut exists seconds after Create
// (select.ts writes film.json); the mp4 takes ~real time to encode. So this is what the user sees
// first, and the mp4 swaps in behind it for share/download. Same pixels, just earlier.
//
// Assets arrive as absolute URLs (signed R2 previews, the API's music stream); asset() passes them
// through. The Heebo font resolves via staticFile → /fonts/Heebo.ttf, which public/fonts serves.
//
// The editor's transport drives this player too: `onReady` hands it play/seek, `onFrame` reports
// the playhead — so the scrubber works the same whether the mp4 or the live cut is on screen.
import { useEffect, useRef } from "react";
import { Player, type PlayerRef } from "@remotion/player";
import { MemoryFilm } from "../../../../src/render/MemoryFilm";
import type { CompiledFilm } from "../../../../src/editplan/compile";
import type { FilmData } from "@/lib/types";

export interface LiveFilmApi {
  toggle(): void;
  /** Seek to a fraction of the film, 0..1. */
  seek(fraction: number): void;
  isPlaying(): boolean;
}

export function LiveFilm({ data, muted, onPlayingChange, onFrame, onReady }: {
  data: FilmData;
  /** Autoplay has to start silent; the sound button flips this. */
  muted: boolean;
  onPlayingChange?: (playing: boolean) => void;
  /** The playhead, every frame: (frame, totalFrames, fps). Throttle on the receiving side. */
  onFrame?: (frame: number, total: number, fps: number) => void;
  /** Play/seek controls, once the player exists (null when it goes away). */
  onReady?: (api: LiveFilmApi | null) => void;
}) {
  const ref = useRef<PlayerRef>(null);
  const film = data.film as unknown as CompiledFilm;
  const total = Math.max(1, film.totalFrames);
  useEffect(() => {
    const p = ref.current; if (!p) return;
    if (muted) p.mute(); else p.unmute();
  }, [muted]);
  useEffect(() => {
    const p = ref.current; if (!p || !onPlayingChange) return;
    const on = () => onPlayingChange(true), off = () => onPlayingChange(false);
    p.addEventListener("play", on); p.addEventListener("pause", off);
    return () => { p.removeEventListener("play", on); p.removeEventListener("pause", off); };
  }, [onPlayingChange]);
  useEffect(() => {
    const p = ref.current; if (!p || !onFrame) return;
    const h = (e: { detail: { frame: number } }) => onFrame(e.detail.frame, total, film.fps);
    p.addEventListener("frameupdate", h);
    return () => p.removeEventListener("frameupdate", h);
  }, [onFrame, total, film.fps]);
  useEffect(() => {
    const p = ref.current; if (!p || !onReady) return;
    onReady({
      toggle: () => { if (p.isPlaying()) p.pause(); else p.play(); },
      seek: (f) => p.seekTo(Math.round(Math.max(0, Math.min(1, f)) * (total - 1))),
      isPlaying: () => p.isPlaying(),
    });
    return () => onReady(null);
  }, [onReady, total]);
  return (
    <div data-testid="live-film" data-plan-version={data.plan_version} style={{ position: "absolute", inset: 0 }}>
      <Player
        ref={ref}
        component={MemoryFilm}
        inputProps={{ film, mediaMap: data.media, musicSrc: data.music_url, watermark: true, musicStartSec: data.music_start_sec }}
        durationInFrames={total}
        fps={film.fps}
        compositionWidth={data.width}
        compositionHeight={data.height}
        style={{ width: "100%", height: "100%" }}
        autoPlay
        loop
        initiallyMuted
        clickToPlay
        controls={false}
        acknowledgeRemotionLicense
      />
    </div>
  );
}
