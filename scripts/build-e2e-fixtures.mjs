#!/usr/bin/env node
// Rebuild the E2E fixtures from a real cached job, so the suite tests against genuine WhatsApp
// output rather than synthetic data. The zips are gitignored (~14MB / ~92MB) — run this once on a
// box that has a cached trip.
//
//   node scripts/build-e2e-fixtures.mjs [jobId]
//
// Produces:
//   e2e/fixtures/paros-small.zip   every 6th photo — spans the whole trip, uploads in seconds
//   e2e/fixtures/paros-full.zip    the real thing, for the occasional realistic run
//   e2e/fixtures/add-photos/       loose images for the "add photos" flow
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const CACHE = "/home/ubuntu/tripreel-cache";
const OUT = join(import.meta.dirname, "..", "e2e", "fixtures");

const jobId = process.argv[2] || readdirSync(CACHE).find((d) => existsSync(join(CACHE, d, "_chat.txt")));
if (!jobId) { console.error(`no cached job with a _chat.txt under ${CACHE}`); process.exit(1); }

const dir = join(CACHE, jobId);
const media = join(dir, "media");
const photos = readdirSync(media).filter((f) => /\.(jpe?g|png)$/i.test(f)).sort();
if (!photos.length) { console.error(`no photos in ${media}`); process.exit(1); }

mkdirSync(OUT, { recursive: true });
mkdirSync(join(OUT, "add-photos"), { recursive: true });

// zip via the system binary — no dependency, and it matches what a phone actually produces.
const build = (name, files) => {
  const path = join(OUT, name);
  const list = join(OUT, ".filelist");
  writeFileSync(list, [join(dir, "_chat.txt"), ...files.map((f) => join(media, f))].join("\n"));
  execFileSync("bash", ["-c", `cd "${media}" && zip -q -j -X -1 "${path}" "${join(dir, "_chat.txt")}" ${files.map((f) => `"${f}"`).join(" ")}`]);
  console.log(`${name}: ${files.length} photos, ${(statSync(path).size / 1e6).toFixed(1)} MB`);
};

build("paros-small.zip", photos.filter((_, i) => i % 6 === 0));
build("paros-full.zip", photos);

// A handful of camera-roll style images for the add-photos flow, renamed so they're obviously the
// user's own and not part of the export.
photos.filter((_, i) => i % 37 === 3).slice(0, 5).forEach((f, i) => {
  writeFileSync(join(OUT, "add-photos", `my-photo-${i + 1}.jpg`), readFileSync(join(media, f)));
});
console.log(`add-photos: ${readdirSync(join(OUT, "add-photos")).length} images`);
console.log(`\nsource job: ${jobId}`);
