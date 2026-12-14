// Recompile film.json from an already-planned editplan.json + musicmap.json in --dir.
// Used by the closing-text fast path (restyle_closing), which patches the editplan without a
// re-flow — the live browser preview reads film.json, so it must be refreshed to match.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compileEditPlan } from "../editplan/compile";
import { loadMusicMap } from "../editplan/beatmap";

const dir = process.argv[process.argv.indexOf("--dir") + 1];
if (!dir) { console.error("usage: compile-film.ts --dir <workdir>"); process.exit(1); }

const plan = JSON.parse(readFileSync(join(dir, "editplan.json"), "utf8"));
const music = loadMusicMap(JSON.parse(readFileSync(join(dir, "musicmap.json"), "utf8")));
const film = compileEditPlan(plan, music);
writeFileSync(join(dir, "film.json"), JSON.stringify(film, null, 2));
const metaPath = join(dir, "render-meta.json");
let meta: Record<string, unknown> = {};
try { meta = JSON.parse(readFileSync(metaPath, "utf8")); } catch { /* fresh */ }
writeFileSync(metaPath, JSON.stringify({ ...meta, planVersion: Date.now() }, null, 2));
console.error(`compiled: ${film.segments.length} segments, ${(film.totalFrames / film.fps).toFixed(1)}s`);
