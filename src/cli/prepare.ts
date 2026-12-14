// PREPARE THE SHOTS — everything the picker needs, and not one Gemini token more.
//
// The design canvas puts the flow in this order: upload → pick your shots → pick music → create.
// The pipeline couldn't do that, because the shots grid was produced BY planning: ingest chained
// straight into plan_story, and there was nothing to choose from until a full cut (brief, captions,
// hero detection, face pass, a render) already existed.
//
// This is the missing first half. It ingests, cuts thumbnails, and pre-picks a starting selection
// from signals that are already free — how much the group replied to a photo, and the quality gates
// ingest applies anyway. No LLM runs until the user says "create", which is what makes the picker
// appear in seconds instead of ninety, and means an abandoned upload costs nothing.
//
// Output: timeline.json · mediamap.json · grid.json · thumbs/ · previews/
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ingest } from "../ingest/ingest";
import { includedMedia } from "../ingest/timeline";
import type { GridItem } from "../story/edits";

const arg = (n: string, d?: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : d;
};

const chatPath = arg("chat");
const mediaDir = arg("media-dir");
const outDir = arg("out", ".")!;
const lengthSec = Number(arg("length-sec") || 30);
const addedFiles = new Set((arg("added") || "").split(",").map((f) => f.trim()).filter(Boolean));

/** Shots for a length, matching the planner: one shot per bar, ~2.5s. */
const capFor = (sec: number) => (sec >= 90 ? 36 : sec >= 60 ? 24 : 12);

async function main() {
  if (!mediaDir) throw new Error("prepare: --media-dir is required");
  const chatText = chatPath ? readFileSync(chatPath, "utf8") : "";

  // The same real extractor plan.ts uses (EXIF/blur/screenshot/dup) — the quality gates have to
  // agree, or the picker would offer shots the planner would later throw away.
  const { extractMedia } = await import("../ingest/extract");
  const raw = await extractMedia(mediaDir, { concurrency: 8 });
  const rawMedia = raw.map((rm) => (addedFiles.has(rm.file) ? { ...rm, source: "upload" as const } : rm));
  const { DEFAULT_GATE } = await import("../ingest/media");
  const gate = { ...DEFAULT_GATE, skipVideo: process.env.INCLUDE_VIDEO !== "1" };
  const { timeline, replyCounts } = ingest(chatText, rawMedia, { gate, protectFiles: addedFiles });

  const usable = includedMedia(timeline).filter((m) => m.type === "image");

  // THE PRE-PICK, without a model. The group's own replies are the strongest free signal we have —
  // it's the same reaction count the drop scoring uses — and the user's own uploads are always in,
  // because they asked for them. Ties break chronologically so the starting reel reads as the trip.
  const cap = capFor(lengthSec);
  const score = (id: string, file: string) =>
    (addedFiles.has(file) ? 1000 : 0) + (replyCounts.get(id) ?? 0);
  const picked = new Set(
    [...usable]
      .sort((a, b) => score(b.id, b.file) - score(a.id, a.file)
        || (a.timestamp || "").localeCompare(b.timestamp || ""))
      .slice(0, cap)
      .map((m) => m.id),
  );

  const grid: GridItem[] = usable
    .slice()
    .sort((a, b) => (a.timestamp || "").localeCompare(b.timestamp || "") || a.file.localeCompare(b.file))
    .map((m) => ({
      mediaId: m.id,
      file: m.file,
      timestamp: m.timestamp,
      included: picked.has(m.id),
      mustInclude: addedFiles.has(m.file),
      greyed: false,
      isDrop: false,
      mine: addedFiles.has(m.file),
    })) as GridItem[];

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "timeline.json"), JSON.stringify(timeline, null, 2));
  writeFileSync(join(outDir, "grid.json"), JSON.stringify(grid, null, 2));
  const mediamap: Record<string, string> = {};
  for (const m of timeline.media) mediamap[m.id] = `media/${m.file}`;
  writeFileSync(join(outDir, "mediamap.json"), JSON.stringify(mediamap, null, 2));

  // Thumbnails for the grid, and ~1280px variants the picker can show full-bleed. Both come from
  // the timeline alone — this is why the split is possible at all.
  const { makeThumbnails } = await import("../ingest/thumbs");
  const items = timeline.media.filter((m) => m.type === "image").map((m) => ({ id: m.id, file: m.file }));
  const thumbs = await makeThumbnails(mediaDir, join(outDir, "thumbs"), items, 8);
  const previews = await makeThumbnails(mediaDir, join(outDir, "previews"), items, 8, 1280);

  console.error(`prepare: ${grid.length} shots, ${picked.size} pre-picked for ${lengthSec}s, `
    + `${thumbs.length} thumbs, ${previews.length} previews — no LLM calls`);
}

main().catch((e) => { console.error(`prepare: ${e instanceof Error ? e.message : e}`); process.exit(1); });
