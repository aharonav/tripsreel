import { EditPlan, Moment, Caption, KenBurns, Transition, Energy, EndTitle } from "./types";

export interface Segment {
  mediaId: string; startFrame: number; durationFrames: number;
  kenBurns: KenBurns; transition: Transition; caption?: Caption;
  boom?: boolean;      // drop hit: flash + zoom-punch + confetti
  buildup?: boolean;   // accelerating zoom + shake into the drop
  title?: EndTitle;    // render a title card instead of a photo
}
export interface CompiledFilm { fps: number; totalFrames: number; segments: Segment[]; }

const TITLE_BEATS = 8; // how long the end title holds

// Clip length expressed in BEATS. Because each clip consumes an integer number of
// beats off the real beat grid, EVERY cut lands exactly on a detected beat — and the
// pacing tracks the music's energy (rapid in the drop, long holds in the breakdown).
const BEATS_BY_ENERGY: Record<Energy, number> = { rapid: 1, high: 2, warm: 4, calm: 6 };

function beatsFor(m: Moment): number {
  if (m.role === "hook") return 4;   // let the opener breathe
  if (m.role === "peak") return 8;   // hold the emotional climax
  return BEATS_BY_ENERGY[m.energy] ?? 4;
}

// Resolve clip boundaries onto actual beat timestamps. Clip 0 starts at frame 0 and
// ends on a beat (absorbing any phase offset); every subsequent cut is on a beat too.
export function compileEditPlan(plan: EditPlan, beats: number[]): CompiledFilm {
  const fps = plan.fps;
  if (beats.length < 2) throw new Error("compileEditPlan needs at least 2 beats");
  const segments: Segment[] = [];
  let cursorFrame = 0;
  let beatIdx = 0;

  // Prepend a designed opening card, if requested.
  if (plan.openTitle) {
    beatIdx = Math.min(TITLE_BEATS, beats.length - 1);
    const endFrame = Math.round(beats[beatIdx] * fps);
    const durationFrames = Math.max(fps * 2, endFrame);
    segments.push({
      mediaId: "", startFrame: 0, durationFrames,
      kenBurns: "still", transition: "fade", title: plan.openTitle,
    });
    cursorFrame = durationFrames;
  }

  for (const m of plan.moments) {
    let endFrame: number;
    if (m.durFrames != null) {
      // Explicit duration (e.g. build-up cuts placed on the accelerating snare roll).
      endFrame = cursorFrame + m.durFrames;
      // Re-sync the beat cursor to the first grid beat at/after this frame so the
      // following beat-counted cuts stay on the kick grid.
      while (beatIdx < beats.length - 1 && Math.round(beats[beatIdx] * fps) < endFrame) beatIdx++;
    } else {
      beatIdx = Math.min(beatIdx + (m.beats ?? beatsFor(m)), beats.length - 1);
      endFrame = Math.round(beats[beatIdx] * fps);
    }
    const durationFrames = endFrame - cursorFrame;
    if (durationFrames <= 0) continue; // ran past the end of the track; skip extras
    segments.push({
      mediaId: m.mediaId, startFrame: cursorFrame, durationFrames,
      kenBurns: m.kenBurns, transition: m.transition, caption: m.caption,
      boom: m.transition === "boom", buildup: m.buildup,
    });
    cursorFrame = endFrame;
  }
  if (segments.length === 0) throw new Error("compileEditPlan produced no segments (track too short for the beat budget)");

  // Append a designed end-title card (held), if requested.
  if (plan.endTitle) {
    beatIdx = Math.min(beatIdx + TITLE_BEATS, beats.length - 1);
    const endFrame = Math.round(beats[beatIdx] * fps);
    const durationFrames = Math.max(fps * 2, endFrame - cursorFrame); // at least 2s even if beats run out
    segments.push({
      mediaId: "", startFrame: cursorFrame, durationFrames,
      kenBurns: "still", transition: "fade", title: plan.endTitle,
    });
    cursorFrame += durationFrames;
  }

  const last = segments[segments.length - 1];
  return { fps, totalFrames: last.startFrame + last.durationFrames, segments };
}
