import { MusicMap } from "./beatmap";

// Highlight (chorus / "פזמון") selection — the Instagram/TikTok behaviour: when a song is
// longer than the cut, don't start at the intro; trim to the CATCHY part. The chorus/hook is
// the highest-energy (and usually most-repeated) section, typically right after the drop. We
// pick a cut-length window that maximises that, START IT ON A PHRASE/DOWNBEAT so it enters
// cleanly, then `windowMusicMap` re-zeroes the structure to that window and the renderer
// starts the music there (a music in-point). Pure + deterministic.

export interface Highlight { startSec: number; endSec: number; }

// Mean energy inside [a,b). Prefers the fine-grained RMS curve (reliable); falls back to
// coarse section energy. 0 when there's no energy info at all.
function windowEnergy(music: MusicMap, a: number, b: number): number {
  if (b <= a) return 0;
  if (music.energyCurve?.length && music.energyHopSec) {
    const h = music.energyHopSec, v = music.energyCurve;
    const i0 = Math.max(0, Math.floor(a / h)), i1 = Math.min(v.length, Math.ceil(b / h));
    if (i1 <= i0) return 0;
    let s = 0;
    for (let i = i0; i < i1; i++) s += v[i];
    return s / (i1 - i0);
  }
  const secs = music.sections;
  if (!secs || !secs.length) return 0;
  let acc = 0;
  for (const s of secs) {
    const lo = Math.max(a, s.startSec), hi = Math.min(b, s.endSec);
    if (hi > lo) acc += (s.energy ?? 0) * (hi - lo);
  }
  return acc / (b - a);
}

export interface HighlightOpts {
  // Where the music's drop should land *within* the window, as a fraction [0,1]. Match this
  // to where the VISUAL climax falls (memory films build long then peak late), so the music
  // drop hits the climax and the chorus plays under the celebration/send-off. Default 1/3.
  dropRel?: number;
  // Relative weight of drop-placement vs. loudness when scoring windows.
  dropWeight?: number;
  // EXACT drop placement: the drop must arrive this many SECONDS into the window. When set (and the
  // track has a drop), the window start is the downbeat closest to (dropSec - dropAtSec) — bar-level
  // precision instead of the phrase-grid scoring, which only tries starts every 4-8 bars and left a
  // 2-3 bar residual that stretched the build-up. Used by the four-on-the-floor cadence, where the
  // drop must land at exactly preDropShots x 1 bar.
  dropAtSec?: number;
}

// Choose the catchy window. Candidates start on phrase boundaries (else downbeats, else
// beats) so the music enters on a musical sentence. Score blends NORMALISED loudness with a
// bonus for placing the drop at `dropRel` of the window (build→drop→chorus payoff).
export function pickHighlight(music: MusicMap, cutLenSec: number, opts: HighlightOpts = {}): Highlight {
  const dur = music.durationSec || music.beats[music.beats.length - 1];
  if (cutLenSec >= dur) return { startSec: 0, endSec: dur };
  const dropRel = opts.dropRel ?? 1 / 3;
  const dropWeight = opts.dropWeight ?? 1;
  const band = 0.25; // how forgiving the drop-placement target is

  // Exact-bar placement (four on the floor): start on the downbeat that puts the drop precisely
  // dropAtSec into the window. Musicality trade-off is deliberate — the window may start mid-phrase,
  // but every cut then falls dead on the bar grid with no residual for the ramp to absorb.
  if (opts.dropAtSec != null && music.dropSec != null && music.downbeats?.length) {
    const target = music.dropSec - opts.dropAtSec;
    const candidates = music.downbeats.filter((t) => t >= 0 && t + cutLenSec <= dur + 1e-6 && t <= music.dropSec!);
    if (candidates.length) {
      const start = candidates.reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a));
      return { startSec: start, endSec: Math.min(start + cutLenSec, dur) };
    }
  }

  const grid = (music.phraseBoundaries?.length ? music.phraseBoundaries
    : music.downbeats?.length ? music.downbeats
    : music.beats).filter((t) => t + cutLenSec <= dur + 1e-6);
  if (!grid.length) return { startSec: 0, endSec: Math.min(cutLenSec, dur) };

  const energies = grid.map((s) => windowEnergy(music, s, s + cutLenSec));
  const maxE = Math.max(0, ...energies);

  let best = grid[0], bestScore = -Infinity;
  grid.forEach((s, i) => {
    const eNorm = maxE > 0 ? energies[i] / maxE : 0;
    let dropScore = 0;
    if (music.dropSec != null && music.dropSec >= s && music.dropSec <= s + cutLenSec) {
      const rel = (music.dropSec - s) / cutLenSec;
      dropScore = Math.max(0, 1 - Math.abs(rel - dropRel) / band);
    }
    const score = eNorm + dropWeight * dropScore;
    if (score > bestScore) { bestScore = score; best = s; }
  });
  return { startSec: best, endSec: Math.min(best + cutLenSec, dur) };
}

// Slice + re-zero a MusicMap to [startSec, endSec]: keep only the structure inside the
// window and shift it to start at 0, so the whole downstream pipeline (phrase cutting, drop
// scheduling, out-point) operates in film time. The renderer plays the track from startSec.
export function windowMusicMap(music: MusicMap, h: Highlight): MusicMap {
  const { startSec: a, endSec: b } = h;
  const inWin = (t: number) => t >= a - 1e-6 && t <= b + 1e-6;
  const shift = (arr?: number[]) => (arr ?? []).filter(inWin).map((t) => +(t - a).toFixed(6));

  const beats = shift(music.beats);
  if (beats.length < 2) throw new Error("windowMusicMap: window too short (need ≥2 beats)");

  const sections = (music.sections ?? [])
    .map((s) => ({ ...s, startSec: Math.max(a, s.startSec), endSec: Math.min(b, s.endSec) }))
    .filter((s) => s.endSec > s.startSec)
    .map((s) => ({ ...s, startSec: +(s.startSec - a).toFixed(6), endSec: +(s.endSec - a).toFixed(6) }));

  const shiftScalar = (t?: number) => (t != null && inWin(t) ? +(t - a).toFixed(6) : undefined);

  // Slice the energy curve to the window (re-indexed to start at 0).
  let energyCurve: number[] | undefined;
  if (music.energyCurve?.length && music.energyHopSec) {
    const h = music.energyHopSec;
    energyCurve = music.energyCurve.slice(Math.max(0, Math.floor(a / h)), Math.ceil(b / h));
  }

  return {
    durationSec: +(b - a).toFixed(6),
    beats,
    downbeats: shift(music.downbeats),
    phraseBoundaries: shift(music.phraseBoundaries),
    sections,
    dropSec: shiftScalar(music.dropSec),
    buildStartSec: shiftScalar(music.buildStartSec),
    energyCurve,
    energyHopSec: energyCurve ? music.energyHopSec : undefined,
  };
}
