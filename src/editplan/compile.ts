import { EditPlan, Caption, KenBurns, Transition } from "./types";

export interface Segment {
  mediaId: string; startFrame: number; durationFrames: number;
  kenBurns: KenBurns; transition: Transition; caption?: Caption;
}
export interface CompiledFilm { fps: number; totalFrames: number; segments: Segment[]; }

const BASE_SEC: Record<string, number> = { high: 1.4, warm: 3.0, calm: 4.5 };

// First beat at or after time `t` (seconds); null if none. Forward-only — never
// returns a beat before `t`, so a snap can never move a cut backward into overlap.
function nextBeatAtOrAfter(beats: number[], t: number): number | null {
  for (const b of beats) if (b >= t - 1e-9) return b;
  return null;
}

export function compileEditPlan(plan: EditPlan, beats: number[]): CompiledFilm {
  const fps = plan.fps;
  const segments: Segment[] = [];
  let cursor = 0; // frames; always == sum of durations so far (gapless)
  for (const m of plan.moments) {
    // Beat-snap the CUT INTO this moment by extending the PREVIOUS segment so the
    // cursor lands on the next beat (forward only). Series renders by duration, so
    // baking the snap into the prior duration is what actually moves the cut.
    if (m.snapToBeat && segments.length > 0) {
      const beat = nextBeatAtOrAfter(beats, cursor / fps);
      if (beat !== null) {
        const targetFrame = Math.round(beat * fps);
        const extra = targetFrame - cursor;
        if (extra > 0) {
          segments[segments.length - 1].durationFrames += extra;
          cursor = targetFrame;
        }
      }
    }
    let sec = BASE_SEC[m.energy] ?? 3.0;
    if (m.role === "hook") sec = 1.2;
    if (m.role === "peak") sec = Math.max(sec, 4.5);
    const durationFrames = Math.round(sec * fps);
    segments.push({ mediaId: m.mediaId, startFrame: cursor, durationFrames,
      kenBurns: m.kenBurns, transition: m.transition, caption: m.caption });
    cursor += durationFrames;
  }
  const last = segments[segments.length - 1];
  return { fps, totalFrames: last.startFrame + last.durationFrames, segments };
}
