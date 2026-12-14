#!/usr/bin/env tsx
// Run the real ingest extractor on a media folder and show what it recovers that the
// light filename+mtime path can't: EXIF capture times, duplicate detection, screenshot /
// blurry / dark drops, and "voice worth sounding" clips (→ nat-sound on the drop).
//
//   npx tsx src/cli/extract-demo.ts [media-dir] [--limit N]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { extractMedia } from "../ingest/extract";
import { ingest } from "../ingest/ingest";
import { includedMedia } from "../ingest/timeline";

const dir = process.argv[2] && !process.argv[2].startsWith("--")
  ? process.argv[2] : join(process.cwd(), "assets", "private", "media");
const li = process.argv.indexOf("--limit");
const limit = li >= 0 ? Number(process.argv[li + 1]) : undefined;
const chatPath = join(process.cwd(), "assets", "private", "chat.txt");

async function main() {
  process.stderr.write(`extracting ${dir}${limit ? ` (limit ${limit})` : ""}…\n`);
  const raw = await extractMedia(dir, { limit, onProgress: (d, t) => { if (d % 25 === 0 || d === t) process.stderr.write(`  ${d}/${t}\r`); } });
  process.stderr.write("\n");

  const exif = raw.filter((r) => r.exifTimestamp).length;
  const hashes = raw.map((r) => r.hash);
  const dups = hashes.length - new Set(hashes).size;
  const blurry = raw.filter((r) => (r.quality?.blurScore ?? 1) < 0.15).length;
  const dark = raw.filter((r) => (r.quality?.darkScore ?? 1) < 0.06).length;
  const videos = raw.filter((r) => r.durationSec != null && /\.(mp4|mov)$/i.test(r.file));
  const voice = raw.filter((r) => r.voiceWorthSounding);

  console.log(`\n=== EXTRACTED ${raw.length} files ===`);
  console.log(`EXIF capture time : ${exif}/${raw.length}`);
  console.log(`duplicate content : ${dups}`);
  console.log(`blurry (gate)     : ${blurry}`);
  console.log(`dark (gate)       : ${dark}`);
  console.log(`videos probed     : ${videos.length}`);
  console.log(`voice-worth clips : ${voice.length}${voice.length ? " → " + voice.map((v) => v.file).slice(0, 5).join(", ") : ""}`);

  // Feed the real signals through ingest and show the quality gate + placement at work.
  const chat = readFileSync(chatPath, "utf8");
  const { timeline } = ingest(chat, raw, { chatName: "פארוס💙" });
  const dropped = timeline.media.filter((m) => !m.included);
  const reasons = dropped.reduce<Record<string, number>>((a, m) => { a[m.dropReason!] = (a[m.dropReason!] ?? 0) + 1; return a; }, {});
  const exifPlaced = includedMedia(timeline).filter((m) => m.placement === "exif").length;
  console.log(`\n=== INGEST with real signals ===`);
  console.log(`kept ${includedMedia(timeline).length} / dropped ${dropped.length}  reasons: ${JSON.stringify(reasons)}`);
  console.log(`media placed by EXIF: ${exifPlaced} (vs message-time fallback for WhatsApp-stripped photos)`);
}
main().catch((e) => { console.error(e); process.exit(1); });
