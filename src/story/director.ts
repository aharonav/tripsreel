// DIRECTOR MODE — the user ordered the shots; the engine only fits them to the music.
//
// The story pipeline (brief → roles → chronological trim → drop re-pick) exists for a reel the AI
// has to compose from a chat export. A reel someone ordered by hand needs none of it, and every one
// of those steps was a way for their order to be overruled: the group photo they put FIRST became
// the "send-off" and played last ("the first image doesn't come to the clip"). Here the order is
// law. Every shot holds one bar; a star holds two; the last shot holds two and carries the closing
// line. Nothing moves.
//
// Stars ("highlights") land on the music. The track has accents — the drops the analyser heard,
// energy onsets, and the phrase starts every 8 bars — and a star's bar position is fixed by the
// order, so there are exactly two levers: WHERE THE SONG STARTS (slide it so the real drop arrives
// on the first star) and HOLDING a shot an extra bar between two stars so the next one lands on the
// next accent. One extra bar per shot at most, so the pacing stays even and the reel stays the
// length the user chose (±a bar per star). All arithmetic is in BAR INDICES on the track's own
// downbeat grid — never in seconds — so a star lands dead on a downbeat even when the tempo drifts.
import { MusicMap, dropCandidates, preferLabeled, secPerBeat } from "../editplan/beatmap";
import { pickHighlight } from "../editplan/highlight";
import { Curation, CuratedMoment } from "./provider";

export interface DirectorOptions {
  /** The user's own in-point into the song (seconds). Snapped to the nearest bar. When set, the
   *  song is not slid to meet the first star; the star is landed by holding shots instead. */
  startSec?: number;
  /** Bars reserved after the last shot for the closing card (0 or 2). */
  closingBars?: number;
  /** Extra bars one shot may hold to land a star on its accent. Default 1. */
  maxStretch?: number;
  /** The reel may not grow past this (seconds) to land stars. Default 90 (the Instagram ceiling). */
  maxSec?: number;
}

/** Extra bars one star may pull in (over the shots before it). Two bars ≈ 4s: enough to reach the
 *  next phrase start, not enough to turn an even cut into a slideshow of long holds. */
export const MAX_EXTRA_BARS = 2;

// drop: a drop the analyser labelled · onset: the energy curve jumping (a chorus hitting) ·
// phrase: an 8-bar phrase start · half: the 4-bar midpoint of a phrase · none: a plain bar start.
export type AccentKind = "drop" | "onset" | "phrase" | "half" | "none";

export interface DirectorFit {
  /** The same shots in the same order, with holdBars + the drop/build-up/ending flags set. */
  curation: Curation;
  startSec: number;   // where the song starts (absolute, on a bar)
  endSec: number;
  /** The full map re-anchored: dropSec = the first star's accent (what compile fires the boom on). */
  music: MusicMap;
  /** Where each star landed, in film time, and what it landed on. */
  landed: { mediaId: string; atSec: number; accent: AccentKind; extraBars: number }[];
}

/** One bar per shot; a star and the ending hold two. */
export const barsOf = (m: CuratedMoment): number => (m.isHighlight || m.role === "send_off" ? 2 : 1);

/** Bar starts (seconds). madmom gives them; a catalog map without them gets every 4th beat. */
export function barGrid(m: MusicMap): number[] {
  if (m.downbeats && m.downbeats.length > 4) return m.downbeats;
  return m.beats.filter((_, i) => i % 4 === 0);
}

function nearestIdx(grid: number[], t: number): number {
  let b = 0;
  for (let i = 1; i < grid.length; i++) if (Math.abs(grid[i] - t) < Math.abs(grid[b] - t)) b = i;
  return b;
}

export function directorCut(curation: Curation, full: MusicMap, opts: DirectorOptions = {}): DirectorFit {
  const grid = barGrid(full);
  const dur = full.durationSec || full.beats[full.beats.length - 1];
  const barSec = 4 * secPerBeat(full.beats);
  const maxStretch = opts.maxStretch ?? 1;
  const closing = opts.closingBars ?? 0;
  const barsCap = Math.floor((opts.maxSec ?? 90) / barSec);

  // THE ORDER IS THE REEL. Drop every structural role the planner assigned; keep only the stars
  // and hold the last shot as the ending (full frame, not the group-closer's letterbox — this is
  // whatever the user chose to end on).
  const last = curation.moments.length - 1;
  const ms: CuratedMoment[] = curation.moments.map((m, i) => ({
    ...m,
    role: i === last && last > 0 ? "send_off" : "journey",
    isDrop: false, isBuildup: false, beats: undefined, holdBars: undefined,
    ...(i === last && last > 0 ? { energy: "warm" as const, fit: "cover" as const } : {}),
  }));
  const stars = ms.map((m, i) => (m.isHighlight ? i : -1)).filter((i) => i >= 0);

  // Accents on the bar grid, strongest first: the drops the analyser labelled, then energy onsets
  // (a chorus hitting), then phrase starts. A star prefers a stronger accent even when a weaker one
  // is nearer — "put it on the drop" is the request; the phrase start is the fallback.
  const cands = dropCandidates(full);
  const labeled = new Set(cands.filter((c) => c.labeled).map((c) => nearestIdx(grid, c.t)));
  const onsets = new Set(cands.filter((c) => !c.labeled).map((c) => nearestIdx(grid, c.t)));
  const phrases = new Set((full.phraseBoundaries?.length ? full.phraseBoundaries : grid.filter((_, i) => i % 8 === 0))
    .map((t) => nearestIdx(grid, t)));
  // Half-phrases: in 4/4 pop and dance the melody turns every 4 bars, so the bar between two
  // phrase starts is a real (if softer) place for a hit. Doubles the stars that find an accent
  // within the stretch budget.
  const halves = new Set([...phrases].map((p) => p + 4).filter((p) => p < grid.length && !phrases.has(p)));
  const accentAt = (idx: number): AccentKind =>
    labeled.has(idx) ? "drop" : onsets.has(idx) ? "onset" : phrases.has(idx) ? "phrase" : halves.has(idx) ? "half" : "none";
  const rank: Record<AccentKind, number> = { drop: 0, onset: 1, phrase: 2, half: 3, none: 4 };

  let bars = ms.map(barsOf);
  const before = (i: number) => bars.slice(0, i).reduce((s, b) => s + b, 0);
  const total = () => bars.reduce((s, b) => s + b, 0) + closing;
  const fits = (startIdx: number) => startIdx + total() <= grid.length - 1 || grid[startIdx] + total() * barSec <= dur + 1e-6;

  // ── Where the song starts ────────────────────────────────────────────────────────────────────
  let startIdx: number;
  if (opts.startSec != null) {
    startIdx = nearestIdx(grid, Math.max(0, opts.startSec));
  } else if (stars.length) {
    // Slide the song so an accent arrives exactly on the first star — a labelled drop when one
    // sits deep enough to support the bars before the star (the longest build wins), else an
    // energy onset, else a phrase start (whichever puts the song's catchiest stretch under the
    // reel). Sliding costs nothing; stretching does, so the first star never stretches.
    const b1 = before(stars[0]);
    const catchy = nearestIdx(grid, pickHighlight(full, total() * barSec, { dropRel: b1 / Math.max(1, total()) }).startSec);
    const drops = preferLabeled(cands).filter((c) => c.labeled).map((c) => ({ ...c, idx: nearestIdx(grid, c.t) }))
      .filter((c) => c.idx >= b1 && fits(c.idx - b1));
    if (drops.length) {
      startIdx = drops.reduce((a, b) => (b.rampSec > a.rampSec ? b : a)).idx - b1;
    } else {
      const deep = (set: Set<number>) => [...set].filter((idx) => idx >= b1 && fits(idx - b1));
      const pool = deep(onsets).length ? deep(onsets) : deep(phrases);
      startIdx = pool.length
        ? pool.reduce((a, b) => (Math.abs(b - b1 - catchy) < Math.abs(a - b1 - catchy) ? b : a)) - b1
        : catchy;
    }
  } else {
    startIdx = nearestIdx(grid, pickHighlight(full, total() * barSec).startSec);
  }

  // ── Land each star on the nearest reachable accent by holding shots before it ──────────────
  const landed: DirectorFit["landed"] = [];
  const land = () => {
    landed.length = 0;
    bars = ms.map(barsOf);
    for (let k = 0; k < stars.length; k++) {
      const i = stars[k];
      const prev = k > 0 ? stars[k - 1] : -1;
      const gap: number[] = [];
      for (let j = prev + 1; j < i; j++) gap.push(j);
      const natural = startIdx + before(i);
      const slack = Math.max(0, Math.min(gap.length * maxStretch, MAX_EXTRA_BARS, barsCap - total()));
      let best: { idx: number; kind: AccentKind } | null = null;
      for (let idx = natural; idx <= natural + slack && idx < grid.length; idx++) {
        const kind = accentAt(idx);
        if (kind === "none") continue;
        if (!best || rank[kind] < rank[best.kind]) best = { idx, kind };
      }
      const target = best ? best.idx : natural;
      const extra = target - natural;
      // Spread the extra bars evenly over the shots between the two stars, one per shot.
      for (let e = 0; e < extra; e++) {
        let j = gap[Math.floor((e + 0.5) * gap.length / extra)];
        // maxStretch > 1: a shot already stretched takes another only when none is left untouched.
        if (bars[j] - barsOf(ms[j]) >= maxStretch) j = gap.find((g) => bars[g] - barsOf(ms[g]) < maxStretch) ?? j;
        bars[j] += 1;
      }
      landed.push({ mediaId: ms[i].mediaId, atSec: +(grid[target] - grid[startIdx]).toFixed(3), accent: best?.kind ?? "none", extraBars: extra });
    }
  };
  land();
  // The song must have room for every shot (and the card) from where it starts. If not, start
  // earlier and land the stars again from there; a song shorter than the reel starts at 0 and the
  // compiler drops what runs past the end (logged by the caller).
  if (!fits(startIdx) && startIdx > 0) {
    startIdx = Math.max(0, grid.length - 1 - total());
    land();
  }

  const endIdx = startIdx + total();
  const startSec = grid[startIdx];
  const endSec = Math.min(dur, endIdx < grid.length ? grid[endIdx] + 1e-3 : dur);
  const anchorIdx = stars.length ? startIdx + before(stars[0]) : -1;

  const moments: CuratedMoment[] = ms.map((m, i) => ({ ...m, holdBars: bars[i] }));
  if (stars.length) {
    const d = stars[0];
    moments[d] = { ...moments[d], isDrop: true, energy: "high" };
    if (d > 0) moments[d - 1] = { ...moments[d - 1], isBuildup: true };
  }

  const music: MusicMap = {
    ...full,
    dropSec: anchorIdx >= 0 && anchorIdx < grid.length ? grid[anchorIdx] : undefined,
    buildStartSec: undefined,
  };
  return { curation: { ...curation, moments }, startSec, endSec, music, landed };
}
