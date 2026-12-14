// Pure music-ducking math, factored out of the Remotion composition so it's unit-testable
// without rendering. `musicVolumeAt` returns the music bed's per-frame volume: full (1.0)
// normally, dipping to `duckTo` while a nat-sound window plays, with short linear ramps at
// each window's edges so the music slides under the diegetic audio rather than cutting.

// A frame window during which a segment's nat-sound plays. Both bounds are absolute
// timeline frames; [start, end) is half-open (end is exclusive).
export interface NatWindow {
  start: number;
  end: number;
  duckTo: number; // 0..1 music level to duck to for THIS window
}

// Frames spent ramping music down into / up out of a nat-sound window.
export const DUCK_RAMP_FRAMES = 8;

// End-resolve fade: multiplier (1→0) over the last `fadeFrames` of the film so the music
// bed resolves at the musical out-point instead of cutting off mid-phrase. Pure + testable.
export function endFadeMultiplier(frame: number, totalFrames: number, fadeFrames: number): number {
  if (fadeFrames <= 0) return 1;
  const start = totalFrames - fadeFrames;
  if (frame <= start) return 1;
  if (frame >= totalFrames) return 0;
  return Math.max(0, Math.min(1, (totalFrames - frame) / fadeFrames));
}

// Music volume at `frame`. With no overlapping window the music is at full volume (1.0).
// Inside a window it ducks to that window's `duckTo`, ramping linearly over DUCK_RAMP_FRAMES
// at the leading and trailing edges. Where windows overlap, the lowest (most ducked) volume
// wins so the music never pops back up mid-overlap.
export function musicVolumeAt(frame: number, windows: NatWindow[]): number {
  let vol = 1;
  for (const w of windows) {
    const ramp = Math.min(DUCK_RAMP_FRAMES, Math.max(0, (w.end - w.start) / 2));
    let wv: number;
    if (frame <= w.start - 1 || frame >= w.end) {
      wv = 1; // fully outside this window
    } else if (frame < w.start + ramp) {
      // Leading ramp: 1.0 -> duckTo
      const t = ramp <= 0 ? 1 : (frame - w.start) / ramp;
      wv = 1 + (w.duckTo - 1) * Math.min(1, Math.max(0, t));
    } else if (frame >= w.end - ramp) {
      // Trailing ramp: duckTo -> 1.0
      const t = ramp <= 0 ? 1 : (w.end - frame) / ramp;
      wv = 1 + (w.duckTo - 1) * Math.min(1, Math.max(0, t));
    } else {
      wv = w.duckTo; // fully inside, past the leading ramp and before the trailing ramp
    }
    vol = Math.min(vol, wv);
  }
  return vol;
}
