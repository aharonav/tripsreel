#!/usr/bin/env node
// Lay a WhatsApp chat export .zip into the POC's asset folders.
//
// Usage:  node scripts/unzip-export.mjs <path-to-export.zip>
//
// What it does:
//   1. unzips the export into a temp dir
//   2. copies image/video media (chronological by WhatsApp's date-stamped filenames)
//      into assets/private/media/
//   3. copies _chat.txt -> assets/private/chat.txt (for reference / future ingest)
//   4. writes a stub assets/private/mediamap.json  ({ "m1": "media/IMG-...jpg", ... })
//
// No npm deps — shells out to the system `unzip`. Re-run safely (overwrites).

import { execSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, statSync, copyFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join, extname, basename } from "node:path";
import { tmpdir } from "node:os";

const MEDIA_EXT = new Set([".jpg", ".jpeg", ".png", ".heic", ".webp", ".mp4", ".mov", ".gif"]);
const SKIP_EXT = new Set([".opus", ".vcf", ".txt"]); // voice notes, contacts, chat log handled separately

const zipPath = process.argv[2];
if (!zipPath || !existsSync(zipPath)) {
  console.error("Usage: node scripts/unzip-export.mjs <path-to-export.zip>");
  process.exit(1);
}

const MEDIA_DIR = "assets/private/media";
mkdirSync(MEDIA_DIR, { recursive: true });

// 1. unzip into a temp dir
const tmp = mkdtempSync(join(tmpdir(), "wa-export-"));
try {
  execSync(`unzip -o ${JSON.stringify(zipPath)} -d ${JSON.stringify(tmp)}`, { stdio: "ignore" });
} catch (e) {
  console.error("Failed to unzip. Is `unzip` installed? (sudo apt-get install unzip)");
  process.exit(1);
}

// 2. walk the temp dir recursively, collect files
function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const all = walk(tmp);

// 3. copy the chat log for reference
const chatLog = all.find((p) => basename(p).startsWith("_chat") && extname(p) === ".txt")
  || all.find((p) => extname(p) === ".txt");
if (chatLog) {
  copyFileSync(chatLog, "assets/private/chat.txt");
  console.log(`chat log  -> assets/private/chat.txt`);
}

// 4. media files, sorted chronologically by the date+sequence WhatsApp embeds in the
//    filename (e.g. IMG-20260602-WA0001 -> 20260602-0001), so photos and videos from the
//    same day interleave correctly regardless of the IMG/VID prefix. Falls back to the
//    raw name when no date is present.
const sortKey = (p) => {
  const m = basename(p).match(/(\d{8}).*?(\d{3,})/); // YYYYMMDD ... NNNN
  return m ? `${m[1]}-${m[2].padStart(6, "0")}` : basename(p);
};
const media = all
  .filter((p) => MEDIA_EXT.has(extname(p).toLowerCase()) && !SKIP_EXT.has(extname(p).toLowerCase()))
  .sort((a, b) => sortKey(a).localeCompare(sortKey(b)));

if (media.length === 0) {
  console.warn("No image/video media found. Did you export WITH media (Attach Media / Include media)?");
}

const mediaMap = {};
media.forEach((src, i) => {
  const name = basename(src);
  copyFileSync(src, join(MEDIA_DIR, name));
  mediaMap[`m${i + 1}`] = `media/${name}`;
});

writeFileSync("assets/private/mediamap.json", JSON.stringify(mediaMap, null, 2) + "\n");
rmSync(tmp, { recursive: true, force: true });

console.log(`media     -> ${MEDIA_DIR}/ (${media.length} files, chronological)`);
console.log(`mediamap  -> assets/private/mediamap.json (m1..m${media.length})`);
console.log(`\nNext: trim mediamap.json to your ~20-25 best moments, then hand-author assets/private/editplan.json (Task 8).`);
