#!/usr/bin/env node
// Render CLI seam — the API worker shells out to this (see services/api/app/services/
// render.py). Merges a job's EditPlan + beat map + media map into Remotion input props and
// renders the `MemoryFilmJob` composition to MP4.
//
//   node scripts/render-film.mjs --editplan ep.json --beatmap bm.json \
//        --mediamap mm.json --out out.mp4 --mode preview|hd
//
// preview = half-res + watermark (cheap free-tier cut); hd = full-res, no watermark
// (runs once, on unlock — design §8 unit economics).
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import os, { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync, spawn } from "node:child_process";

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const editPlanPath = arg("editplan");
const beatmapPath = arg("beatmap");      // bare beat list OR a full MusicMap
const musicmapPath = arg("musicmap");    // explicit MusicMap (preferred; enables phrasing)
const mediamapPath = arg("mediamap");
const out = arg("out", "out.mp4");
const mode = arg("mode", "preview");
// AAC encoding adds ~28ms of priming delay (measured: median +28ms between the beatmap grid and
// the rendered video's percussive onsets), so every musical beat lands slightly AFTER its visual
// cut — video leading audio, the perceptually bad direction. Start the bed that much further into
// the track so the beats arrive back on the cuts.
const AAC_DELAY_COMP_SEC = 0.028;
const musicStartSec = Number(arg("music-start", "0")) + AAC_DELAY_COMP_SEC; // highlight in-point (chorus)
const publicDir = arg("public-dir"); // where staticFile() resolves media (per-job media dir)
const frames = arg("frames"); // optional "A-B" range (debug/preview a window)
const musicStructPath = musicmapPath || beatmapPath;
if (!editPlanPath || !musicStructPath || !mediamapPath) {
  console.error("usage: render-film.mjs --editplan <f> (--musicmap <f> | --beatmap <f>) --mediamap <f> --out <f> --mode preview|hd");
  process.exit(2);
}

const editPlan = JSON.parse(readFileSync(editPlanPath, "utf8"));
const struct = JSON.parse(readFileSync(musicStructPath, "utf8"));
const mediaMap = JSON.parse(readFileSync(mediamapPath, "utf8"));
// A MusicMap object (has phraseBoundaries/sections) is passed through whole so the
// compiler can phrase-snap; a bare array is just beats. Both are valid BeatInput.
const music = struct;
const hd = mode === "hd";

// A SHOT WHOSE MEDIA CANNOT BE RESOLVED IS DROPPED, NOT FATAL.
//
// `asset(mediaMap[s.mediaId])` is undefined for a moment the media map doesn't know, and Remotion
// dies on it with "Cannot read properties of undefined (reading 'startsWith')" — which reaches the
// user as "unexpected error" after a two-minute wait, with the whole reel lost. It happened for
// real: the wizard pinned `staged:<file>` placeholder ids (photos uploaded but not yet merged into
// the timeline), so 21 of 36 moments named media that did not exist.
//
// Dropping them BEFORE the props are written is what keeps the film coherent: the compile inside
// the composition re-fits the music around whatever shots remain, so the cut is shorter but still
// beat-locked. Title/card moments carry no mediaId and are left alone.
{
  const before = editPlan.moments?.length ?? 0;
  const bad = (editPlan.moments ?? []).filter((m) => m.mediaId && !mediaMap[m.mediaId]);
  if (bad.length) {
    editPlan.moments = editPlan.moments.filter((m) => !m.mediaId || mediaMap[m.mediaId]);
    console.error(`render: dropped ${bad.length}/${before} shot(s) with no media in the map — `
      + bad.slice(0, 6).map((m) => m.mediaId).join(", ") + (bad.length > 6 ? ", …" : ""));
    // Also drop nat-sound references to media that vanished with them. `natSound.mediaId` is
    // OPTIONAL — omitted means "this video moment's own embedded audio" — so only a NAMED id that
    // the map doesn't know is dead; stripping the others would silence legitimate diegetic sound.
    for (const m of editPlan.moments) {
      if (m.natSound?.mediaId && !mediaMap[m.natSound.mediaId]) delete m.natSound;
    }
  }
  if (!(editPlan.moments ?? []).some((m) => m.mediaId)) {
    console.error("render: every shot in this plan names media that isn't in the media map — "
      + "refusing to render an empty film.");
    process.exit(3);
  }
}

// Remotion reads input props from a JSON file via --props.
const props = {
  editPlan,
  music,
  mediaMap,
  musicSrc: editPlan.music,
  // NO WATERMARK, EVER. The shared reel is a gift to the group, not an ad — a stamp across a
  // friend's holiday film makes the SENDER look cheap, which is the opposite of what gets shared.
  // The paid tier is the FILE: full 1080x1920, downloadable, yours to post. (Set WATERMARK=1 to
  // bring it back for the free cut if conversion ever needs it.)
  watermark: !hd && process.env.WATERMARK === "1",
  musicStartSec,  // start the bed at the chosen highlight (chorus in-point)
};
const dir = mkdtempSync(join(tmpdir(), "tripreel-render-"));
const propsPath = join(dir, "props.json");
writeFileSync(propsPath, JSON.stringify(props));

// Render frames across ALL cores. Remotion's default concurrency is conservative (~half the
// cores), which left a 90s preview using ~2 of 8 and taking ~53s. One Chromium tab per core, minus
// one so the box stays responsive, saturates the CPU — the frame render is embarrassingly parallel.
const cores = Math.max(1, (os.availableParallelism?.() ?? os.cpus().length));
const concurrency = Math.max(1, cores - 1);

const argv = [
  "remotion", "render", "src/index.ts", "MemoryFilmJob", out,
  `--props=${propsPath}`,
  "--log=error",
  `--concurrency=${concurrency}`,
  // The preview is a streamed proxy — a faster x264 preset saves encode CPU without mattering
  // visually, but not so fast that the file balloons (it's what friends actually watch).
  ...(hd ? [] : ["--x264-preset=veryfast"]),
  // NOTE (measured 2026-08-06): the output is tagged `yuvj420p` / `color_range=pc` — full range,
  // because the source frames are JPEGs. Remotion's `--pixel-format=yuv420p` does NOT change it:
  // it only sets ffmpeg's `-pix_fmt`, and ffmpeg keeps the input's full-range tag, so the flag was
  // a no-op and has been removed rather than left here looking like a fix. Every modern player
  // reads the tag correctly; a minority of older Android decoders assume limited range and show
  // slightly crushed blacks. Fixing it properly needs a re-encode with
  // `-vf scale=in_range=full:out_range=limited -color_range tv`, which costs a second pass.
];
if (publicDir) argv.push(`--public-dir=${publicDir}`); // serve this job's media
if (frames) argv.push(`--frames=${frames}`);          // optional window
// The free cut is what everyone WATCHES (the share link), so it can't look soft on a modern
// phone — 0.5 scale is 540x960, visibly mushy on a 1080-wide screen. 0.75 gives 810x1440: still
// ~44% of the pixels of a full render, and clean on any handset; full res stays the paid
// difference. The scale MUST divide 1080x1920 into whole numbers — Remotion rejects fractional
// dimensions outright (0.72 → height 1382.4 → "must be an integer").
if (!hd) argv.push("--scale=0.75");

// PROGRESS. A 60s reel renders for about a minute, and with Remotion silenced (--log=error) the
// app's progress bar sat on "Rendering your reel" the whole time — users read that as stuck.
// When RENDER_PROGRESS_FILE is set, run at info level, pick the frame counter out of Remotion's
// output, and keep the fraction done in that file for the worker to report. Other output passes
// through untouched.
const progressFile = process.env.RENDER_PROGRESS_FILE;
if (!progressFile) {
  const res = spawnSync("npx", argv, { stdio: "inherit" });
  process.exit(res.status ?? 1);
}
const logAt = argv.indexOf("--log=error");
if (logAt >= 0) argv[logAt] = "--log=info";
const child = spawn("npx", argv, { stdio: ["ignore", "pipe", "pipe"] });
let last = -1;
const watch = (stream, sink) => {
  let buf = "";
  stream.on("data", (chunk) => {
    sink.write(chunk);
    buf = (buf + chunk.toString()).slice(-4000);
    // Remotion prints e.g. "Rendered 340/1920" (and "Encoded 300/1920" while stitching).
    const all = [...buf.matchAll(/(Rendered|Rendering frames|Encoded|Stitched)[^0-9]*(\d+)\s*\/\s*(\d+)/gi)];
    const m = all[all.length - 1];
    if (!m) return;
    const done = +m[2], total = +m[3];
    if (!total) return;
    // Rendering frames is ~85% of the wall time; encoding the rest.
    const encoding = /encod|stitch/i.test(m[1]);
    const frac = Math.min(0.99, encoding ? 0.85 + 0.15 * (done / total) : 0.85 * (done / total));
    const pct = Math.floor(frac * 100);
    if (pct !== last) { last = pct; try { writeFileSync(progressFile, String(frac)); } catch { /* best effort */ } }
  });
};
watch(child.stdout, process.stdout);
watch(child.stderr, process.stderr);
child.on("close", (code) => process.exit(code ?? 1));
