#!/usr/bin/env node
// Verify a RENDERED reel against the properties users actually complain about — run on the real
// mp4, not on compile math (compile math said everything was fine while cuts rendered mid-bar).
//
//   node scripts/verify-reel.mjs <path-to-dir-with(preview.mp4,editplan.json,musicmap.json)>
//
// Checks:
//   1. BEAT  — every detected visual cut lands on the beatmap grid (±150ms)
//   2. BARS  — every cut lands on a DOWNBEAT, not a mid-bar beat (the "beat totally off" bug)
//   3. HOLDS — no image is held longer than 3 bars mid-reel (the frozen-buildup bug)
//   4. CAPS  — the editplan carries at least 3 captions (the "no whatsapp messages" bug)
//   5. TAIL  — a send_off shot exists and a closing line is set
// Exits non-zero with a readable report on any failure. Requires ffmpeg + the audio venv (librosa).
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir || !existsSync(join(dir, "preview.mp4"))) {
  console.error("usage: verify-reel.mjs <dir with preview.mp4 + editplan.json + musicmap.json>");
  process.exit(2);
}
const ep = JSON.parse(readFileSync(join(dir, "editplan.json"), "utf8"));
const mm = JSON.parse(readFileSync(join(dir, "musicmap.json"), "utf8"));
const fails = [];
const ok = (name, cond, detail) => {
  console.log(`${cond ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) fails.push(name);
};

// Detect cuts from the RENDERED pixels.
let cuts = [];
try {
  const out = execFileSync("bash", ["-c", `ffmpeg -i "${join(dir, "preview.mp4")}" -vf "select='gt(scene,0.3)',showinfo" -f null - 2>&1 | grep -oE "pts_time:[0-9.]+" | cut -d: -f2`]).toString().trim();
  cuts = out ? out.split("\n").map(Number) : [];
} catch { /* no cuts detected */ }

const beats = mm.beats ?? [];
const downbeats = mm.downbeats ?? [];
const near = (t, grid, tol) => grid.some((g) => Math.abs(g - t) <= tol);

// 1+2: every rendered cut on the grid, and on a BAR.
const offGrid = cuts.filter((c) => !near(c, beats, 0.15));
const offBar = cuts.filter((c) => !near(c, downbeats, 0.15));
ok("cuts on beat grid", offGrid.length === 0, offGrid.length ? `off: ${offGrid.map((c) => c.toFixed(2)).join(", ")}` : `${cuts.length} cuts checked`);
ok("cuts on downbeats (bars)", offBar.length === 0, offBar.length ? `mid-bar: ${offBar.map((c) => c.toFixed(2)).join(", ")}` : "");

// 3: no frozen holds mid-reel (last shot + closing card are allowed to hold).
const barSec = downbeats.length > 1 ? downbeats[1] - downbeats[0] : 2.5;
const bounds = [0, ...cuts];
const holds = bounds.slice(0, -1).map((t, i) => bounds[i + 1] - t);
const frozen = holds.filter((h) => h > 3 * barSec + 0.2);
ok("no frozen holds (≤3 bars mid-reel)", frozen.length === 0, frozen.length ? `held ${frozen.map((h) => h.toFixed(1) + "s").join(", ")}` : "");

// 4: captions present in the plan.
const caps = ep.moments.filter((m) => m.caption?.text).length;
ok("captions (≥3)", caps >= 3, `${caps} captioned of ${ep.moments.length} shots`);

// 5: THE ANCHOR — the boom's white flash must land on the musical drop. The drop annotation is
// snapped to the downbeat grid exactly like the engine does (loadMusicMap), then we find the
// brightest frame near it (the flash peaks ~2 frames in) and require it within a third of a bar.
if (mm.dropSec != null && downbeats.length) {
  const drop = downbeats.reduce((a, b) => (Math.abs(b - mm.dropSec) < Math.abs(a - mm.dropSec) ? b : a));
  try {
    const out = execFileSync("bash", ["-c",
      `ffprobe -f lavfi -i "movie=${join(dir, "preview.mp4")},select='between(t\,${Math.max(0, drop - 1.5)}\,${drop + 1.5})',signalstats" -show_entries frame=pts_time:frame_tags=lavfi.signalstats.YAVG -of csv=p=0 2>/dev/null`,
    ]).toString().trim().split("\n").map((l) => l.split(","));
    let best = null;
    for (const [t, y] of out) if (!best || +y > +best[1]) best = [+t, +y];
    const flashAt = best ? best[0] : NaN;
    const barSec = downbeats.length > 1 ? downbeats[1] - downbeats[0] : 2.5;
    ok("boom flash on the drop", Math.abs(flashAt - drop) <= barSec / 3 + 0.07,
      `flash ${flashAt?.toFixed?.(2)}s vs drop ${drop.toFixed(2)}s`);
  } catch { ok("boom flash on the drop", false, "flash not measurable"); }
}

// 6: the ending.
ok("send_off shot present", ep.moments.some((m) => m.role === "send_off"));
ok("closing line present", !!(ep.closingLine && String(ep.closingLine).trim()));

console.log(fails.length ? `\nFAILED: ${fails.join(" · ")}` : "\nALL CHECKS PASSED");
process.exit(fails.length ? 1 : 0);
