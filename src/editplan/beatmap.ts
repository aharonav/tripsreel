export interface BeatMap { durationSec: number; beats: number[]; }

export function loadBeatMap(json: unknown): BeatMap {
  const b = json as BeatMap;
  if (!b || !Array.isArray(b.beats) || b.beats.length === 0)
    throw new Error("BeatMap must have non-empty beats");
  for (let i = 1; i < b.beats.length; i++)
    if (b.beats[i] <= b.beats[i - 1]) throw new Error("BeatMap beats must be strictly ascending");
  return b;
}

export function nearestBeat(beats: number[], t: number): number {
  return beats.reduce((best, cur) => Math.abs(cur - t) < Math.abs(best - t) ? cur : best, beats[0]);
}

// ─────────────────────────────────────────────────────────────────────────────
// MusicMap — the richer music-structure analysis that drives music↔story matching.
// Beats alone make cuts land on the grid; the MusicMap adds the *musical sentence*
// structure so cuts land on PHRASE boundaries (the "ditty" stays intact), the visual
// arc follows the song's arc (build → drop → payoff), and the film ends on a musical
// boundary that resolves. Produced by scripts/analyze_structure.py (librosa); consumed
// by compile.ts. A plain `number[]` (bare beats) is still accepted everywhere for
// back-compat — the structure features just don't kick in.
// ─────────────────────────────────────────────────────────────────────────────
export type SectionLabel = "intro" | "build" | "drop" | "chorus" | "verse" | "breakdown" | "outro";
export interface Section { startSec: number; endSec: number; label: SectionLabel; energy?: number; }

export interface MusicMap {
  durationSec: number;
  beats: number[];               // every beat (seconds), strictly ascending
  downbeats?: number[];          // bar starts (seconds)
  phraseBoundaries?: number[];   // 4/8/16-bar phrase starts — where the "ditty" begins/ends
  sections?: Section[];          // intro/build/drop/chorus/breakdown…
  dropSec?: number;              // the drop hit
  buildStartSec?: number;        // where tension starts ramping into the drop
  // Downsampled loudness/energy (RMS) curve — the reliable signal for picking the catchy
  // window (chorus/hook). `energyCurve[i]` covers [i*energyHopSec, (i+1)*energyHopSec).
  energyCurve?: number[];
  energyHopSec?: number;
}

export type BeatInput = number[] | MusicMap;

export function isMusicMap(x: BeatInput): x is MusicMap {
  return !Array.isArray(x) && Array.isArray((x as MusicMap).beats);
}

export function loadMusicMap(json: unknown): MusicMap {
  let m = json as MusicMap;
  if (!m || !Array.isArray(m.beats) || m.beats.length === 0)
    throw new Error("MusicMap must have non-empty beats");
  for (let i = 1; i < m.beats.length; i++)
    if (m.beats[i] <= m.beats[i - 1]) throw new Error("MusicMap beats must be strictly ascending");
  for (const key of ["downbeats", "phraseBoundaries"] as const) {
    const arr = m[key];
    if (arr && !Array.isArray(arr)) throw new Error(`MusicMap.${key} must be an array`);
  }
  // THE DROP IS THE ANCHOR. The structure analyzer's dropSec and madmom's beat grid come from
  // different algorithms and can disagree by a fraction of a bar — measured 0.67s on a real track,
  // which fired the boom two-thirds of a bar before the audible drop (the single most noticeable
  // sync point in the reel). The grid is the rhythm authority, so snap the annotations onto it ONCE
  // here; every consumer (window placement, scheduler, compiler) then agrees on the same instant.
  const snap = (t: number | undefined, grid: number[] | undefined): number | undefined => {
    if (t == null || !grid?.length) return t;
    return grid.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a));
  };
  if (m.downbeats?.length) {
    // A track often has MORE THAN ONE drop. Default anchor = the candidate with the LONGEST
    // build-up ramp (the tension that pays off when the boom lands). The story engine may
    // override this per-reel via dropCandidates() when the visual build needs a drop that sits
    // deeper into the track (feasibility beats ramp length — see fitCurationToMusic).
    const cands = dropCandidates(m);
    const chosen = cands.length ? preferLabeled(cands).reduce((a, b) => (b.rampSec > a.rampSec ? b : a)) : undefined;
    m = {
      ...m,
      dropSec: snap(chosen?.t ?? m.dropSec, m.downbeats),
      buildStartSec: snap(
        chosen && chosen.rampSec > 0 ? chosen.t - chosen.rampSec : m.buildStartSec, m.downbeats),
    };
  }
  return m;
}

// Every plausible drop in the track, each with the length of the energy ramp building into it.
// Candidates = every `drop`-labelled section start + the analyzer's dropSec annotation, deduped.
// rampSec walks the RMS curve back from the hit to the preceding trough (small dips tolerated);
// 0 when there's no energy curve to measure.
// `labeled` = the analyzer actually heard a drop there (a `drop` section / its dropSec), as opposed
// to an energy-curve onset. Onsets are a FALLBACK for a highlight the labelled drop can't reach: on
// a track that is loud nearly all the way through (a house remix measured flat at ~0.3 RMS) they
// fire every few seconds, their "ramp" lengths are noise, and letting them compete with the real
// drop put the boom 12s after the drop you can hear — the starred highlight missed it entirely.
export interface DropCandidate { t: number; rampSec: number; labeled: boolean; }
/** The labelled drops when there are any, otherwise everything. */
export function preferLabeled(cands: DropCandidate[]): DropCandidate[] {
  const labeled = cands.filter((c) => c.labeled);
  return labeled.length ? labeled : cands;
}
export function dropCandidates(m: MusicMap): DropCandidate[] {
  const cands: number[] = [];
  const labeledAt: number[] = [];
  for (const s of m.sections ?? []) if (s.label === "drop") { cands.push(s.startSec); labeledAt.push(s.startSec); }
  if (m.dropSec != null) { cands.push(m.dropSec); labeledAt.push(m.dropSec); }
  // ALSO derive candidates from the energy curve itself: every onset where the RMS crosses into
  // the track's high band (a chorus/drop hitting) is a place a boom can land. The analyzer labels
  // ONE drop — usually the first — but a 90s reel with a late starred highlight needs an anchor
  // DEEP in the track; without these, the only candidate was the early drop and the highlight got
  // yanked to the start of the reel (observed on a real 36-shot reel).
  if (m.energyCurve?.length && m.energyHopSec) {
    const e = m.energyCurve, hop = m.energyHopSec;
    const hi = 0.75 * Math.max(...e);
    for (let i = 1; i < e.length; i++) {
      if (e[i] >= hi && e[i - 1] < hi) cands.push(i * hop);
    }
  }
  // Merge candidates within 2s of each other; a merged one is labelled if any member was.
  const isLabeled = (t: number) => labeledAt.some((l) => Math.abs(l - t) <= 2);
  const uniq = cands.sort((a, b) => a - b).filter((t, i, a) => i === 0 || t - a[i - 1] > 2);
  const rampAt = (t: number): number => {
    if (!m.energyCurve?.length || !m.energyHopSec) return 0;
    const e = m.energyCurve, hop = m.energyHopSec;
    let i = Math.min(e.length - 1, Math.max(1, Math.round(t / hop)));
    let steps = 0;
    while (i - 1 >= 0 && e[i - 1] <= e[i] * 1.04 && steps * hop < 30) { i--; steps++; }
    return steps * hop;
  };
  // A merged group that contains a labelled time IS that time — an onset 2s early must not drag
  // the boom off the drop the analyzer actually heard.
  const exact = (t: number) => labeledAt.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a));
  return uniq.map((t) => (isLabeled(t) ? exact(t) : t))
    .filter((t, i, a) => a.indexOf(t) === i)
    .map((t) => ({ t, rampSec: rampAt(t), labeled: isLabeled(t) }));
}

// First grid value at or after `t` (seconds); returns the last value if none is later.
export function nextAtOrAfter(grid: number[], t: number): number {
  for (const g of grid) if (g >= t - 1e-6) return g;
  return grid[grid.length - 1];
}

// Median beat interval (seconds/beat) — robust seconds↔beats conversion without a tempo field.
export function secPerBeat(beats: number[]): number {
  if (beats.length < 2) return 0.5;
  const diffs = [];
  for (let i = 1; i < beats.length; i++) diffs.push(beats[i] - beats[i - 1]);
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)] || 0.5;
}
