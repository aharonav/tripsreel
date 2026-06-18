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
