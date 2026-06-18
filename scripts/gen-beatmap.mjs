// Minimal beat-map generator. For the POC, if automated detection is unavailable,
// fall back to a fixed-BPM grid (set BPM to the track's tempo from any BPM-finder site).
import { writeFileSync } from "node:fs";
const BPM = Number(process.argv[2] ?? 120);
const DURATION = Number(process.argv[3] ?? 60);
const interval = 60 / BPM;
const beats = [];
for (let t = 0; t < DURATION; t += interval) beats.push(Number(t.toFixed(3)));
writeFileSync("assets/private/beatmap.json", JSON.stringify({ durationSec: DURATION, beats }, null, 2));
console.log(`wrote ${beats.length} beats @ ${BPM} BPM`);
