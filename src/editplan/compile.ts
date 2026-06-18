import { EditPlan, Caption, KenBurns, Transition } from "./types";
import { nearestBeat } from "./beatmap";

export interface Segment {
  mediaId: string; startFrame: number; durationFrames: number;
  kenBurns: KenBurns; transition: Transition; caption?: Caption;
}
export interface CompiledFilm { fps: number; totalFrames: number; segments: Segment[]; }

const BASE_SEC: Record<string, number> = { high: 1.4, warm: 3.0, calm: 4.5 };

export function compileEditPlan(plan: EditPlan, beats: number[]): CompiledFilm {
  const fps = plan.fps;
  const segments: Segment[] = [];
  let cursor = 0; // frames
  for (const m of plan.moments) {
    let sec = BASE_SEC[m.energy] ?? 3.0;
    if (m.role === "hook") sec = 1.2;
    if (m.role === "peak") sec = Math.max(sec, 4.5);
    let startFrame = cursor;
    if (m.snapToBeat) {
      const snappedSec = nearestBeat(beats, cursor / fps);
      startFrame = Math.round(snappedSec * fps);
    }
    const durationFrames = Math.round(sec * fps);
    segments.push({ mediaId: m.mediaId, startFrame, durationFrames,
      kenBurns: m.kenBurns, transition: m.transition, caption: m.caption });
    cursor = startFrame + durationFrames;
  }
  const last = segments[segments.length - 1];
  return { fps, totalFrames: last.startFrame + last.durationFrames, segments };
}
