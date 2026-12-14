import { Curation, CuratedMoment } from "./provider";
import { MusicMap } from "../editplan/beatmap";
import { Role, Energy } from "../editplan/types";

// scheduleToMusic — fit the curated content to the song's STRUCTURE so the visual arc
// lands on the musical arc (design §4): the build-up clip fills the build section and the
// climax shot lands exactly on the DROP. It rewrites per-moment beat budgets (and trims
// journey moments if there isn't room before the drop), preserving the hook, must-includes,
// build-up, drop and send-off. Pure + deterministic. No drop info ⇒ curation unchanged.

// Beat-budget weight per moment, mirroring the compiler's defaults (so relative pacing is
// preserved while we rescale to hit the drop).
// Punchy pacing: most shots hold 1–3 beats so the picture changes ON the beat (not every
// 3–4s), which is what makes a reel read as "cut to the music".
const BEATS_BY_ENERGY: Record<Energy, number> = { rapid: 1, high: 2, warm: 2, calm: 3 };
function weight(role: Role, energy: Energy): number {
  if (role === "hook") return 3;
  if (role === "peak") return 6;
  return BEATS_BY_ENERGY[energy] ?? 2;
}

export interface ArcEstimate {
  totalBeats: number;     // natural film length in beats (default budgets)
  preDropBeats: number;   // beats before the climax/drop moment
  dropFraction: number;   // where the climax falls in the film [0.15, 0.85]
}

// Estimate the film's arc from the curation's default pacing — used to size the music
// highlight window (≈ film length) and to place the music drop where the VISUAL climax
// falls (memory films build long then peak late, so the drop is usually ~2/3 through).
export function estimateArc(curation: Curation): ArcEstimate {
  const ms = curation.moments;
  const w = (m: CuratedMoment) => weight(m.role, m.energy);
  const total = ms.reduce((s, m) => s + w(m), 0) || 1;
  const dropIdx = ms.findIndex((m) => m.isDrop);
  const pre = dropIdx > 0 ? ms.slice(0, dropIdx).reduce((s, m) => s + w(m), 0) : 0;
  const frac = dropIdx > 0 ? pre / total : 0.66;
  return { totalBeats: total, preDropBeats: pre, dropFraction: Math.min(0.85, Math.max(0.15, frac)) };
}

function idxNearest(beats: number[], t: number): number {
  let bi = 0, bd = Infinity;
  for (let i = 0; i < beats.length; i++) {
    const d = Math.abs(beats[i] - t);
    if (d < bd) { bd = d; bi = i; }
  }
  return bi;
}

// Split `total` beats across `weights`, integers ≥1 summing to total (largest-remainder).
function distribute(weights: number[], total: number): number[] {
  const n = weights.length;
  if (n === 0) return [];
  if (total <= n) return weights.map(() => 1); // can't subdivide below 1 beat each
  const sumW = weights.reduce((a, b) => a + b, 0) || n;
  const raw = weights.map((w) => 1 + (w / sumW) * (total - n));
  const floor = raw.map(Math.floor);
  let rem = total - floor.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0]);
  for (let k = 0; k < rem; k++) floor[order[k % n][1]]++;
  return floor;
}

export function scheduleToMusic(curation: Curation, music: MusicMap): Curation {
  if (music.dropSec == null) return curation;
  const beats = music.beats;
  const dropBeat = idxNearest(beats, music.dropSec);
  const buildBeat = music.buildStartSec != null
    ? idxNearest(beats, music.buildStartSec)
    : Math.max(0, dropBeat - 8);
  if (dropBeat < 2) return curation; // drop too early to schedule against

  const ms = curation.moments;
  const dropIdx = ms.findIndex((m) => m.isDrop);
  if (dropIdx <= 0) return curation; // need content before the drop

  // Partition the pre-drop content: hook + journey (fill [0, build]) and the build-up clip
  // (fills [build, drop]). Everything from the drop onward keeps its default pacing.
  const buildupIdx = ms.slice(0, dropIdx).map((m) => !!m.isBuildup).lastIndexOf(true);
  const preFill: { m: CuratedMoment; i: number }[] = [];
  for (let i = 0; i < dropIdx; i++) if (i !== buildupIdx) preFill.push({ m: ms[i], i });

  // The ramp is a PUNCH, not a poster: cap it at 2 bars (8 beats). Unbounded it absorbed the whole
  // gap to the musical drop — one image on screen for ~9s ("0:08 to 0:18") whenever pre-drop content
  // ran short. The surplus beats go to the journey shots below instead, so the whole intro breathes
  // longer and the buildup stays a tight 2-bar ramp into the boom.
  const MAX_BUILDUP_BEATS = 8;
  const buildupBeats = buildupIdx >= 0 ? Math.min(MAX_BUILDUP_BEATS, Math.max(1, dropBeat - buildBeat)) : 0;
  const fillBeats = Math.max(preFill.length ? 1 : 0, dropBeat - buildupBeats);

  // If there are more pre-drop moments than beats to hold them, trim trailing non-essential
  // journey shots (keep the hook[0] + must-includes) so the rest can breathe.
  let kept = preFill;
  if (fillBeats < preFill.length) {
    const essential = preFill.filter((p) => p.i === 0 || p.m.mustInclude);
    const trimmable = preFill.filter((p) => p.i !== 0 && !p.m.mustInclude);
    const keepCount = Math.max(essential.length, fillBeats);
    // drop trimmable from the END until we fit
    const keepTrimmable = trimmable.slice(0, Math.max(0, keepCount - essential.length));
    const keepSet = new Set([...essential, ...keepTrimmable].map((p) => p.i));
    kept = preFill.filter((p) => keepSet.has(p.i));
  }

  const budgets = distribute(kept.map((p) => weight(p.m.role, p.m.energy)), fillBeats);
  const beatsByIndex = new Map<number, number>();
  kept.forEach((p, k) => beatsByIndex.set(p.i, budgets[k]));
  if (buildupIdx >= 0) beatsByIndex.set(buildupIdx, buildupBeats);

  // Rebuild the moment list: drop trimmed-out journey shots, apply scheduled beats.
  const keptPre = new Set(kept.map((p) => p.i));
  const moments: CuratedMoment[] = [];
  ms.forEach((m, i) => {
    if (i < dropIdx) {
      if (i !== buildupIdx && !keptPre.has(i)) return; // trimmed
      moments.push({ ...m, beats: beatsByIndex.get(i) });
    } else {
      moments.push({ ...m }); // drop + climax + send-off keep default pacing
    }
  });

  return { ...curation, moments };
}
