#!/usr/bin/env tsx
// Live test: run the Gemini Story Intelligence on the real Paros export and compare its
// StoryBrief to the deterministic heuristic. Needs a Google key.
//
//   GEMINI_API_KEY=... GEMINI_MODEL=<model-id> \
//     npx tsx src/cli/test-gemini-brief.ts
//
// Prints both briefs side by side (trip, places, drop, crowd favourites) so you can judge
// whether the vision model picks a better story.
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ingest, RawMedia } from "../ingest/ingest";
import { HeuristicBriefProvider } from "../storybrief/heuristic";
import { GeminiBriefProvider } from "../storybrief/providers/gemini";
import { mergeBriefs } from "../storybrief/providers/hybrid";
import { StoryBrief, loadStoryBrief } from "../story/brief";
import { StoryEngine } from "../story/engine";
import { compileEditPlan } from "../editplan/compile";
import { loadBeatMap, loadMusicMap } from "../editplan/beatmap";

// Load a local .env (gitignored) into process.env so you can keep the real key out of the
// shell history and out of git — just drop it in ./.env. Existing env vars win.
function loadDotEnv(path = join(process.cwd(), ".env")): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
loadDotEnv();

const KEY = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
const MODEL = process.env.GEMINI_MODEL;
const ASSETS = join(process.cwd(), "assets", "private");

if (!KEY || !MODEL) {
  console.error(
    "Set GEMINI_API_KEY and GEMINI_MODEL first, e.g.:\n" +
    "  GEMINI_API_KEY=ya29... GEMINI_MODEL=gemini-2.5-pro npx tsx src/cli/test-gemini-brief.ts\n" +
    "(use the exact Gemini model id you want to test)",
  );
  process.exit(2);
}

async function loadTimeline() {
  const chat = readFileSync(join(ASSETS, "chat.txt"), "utf8");
  const dir = join(ASSETS, "media");
  // Use the real extractor (cached) so blur/dup/voice-worth signals are present. Light
  // filename+mtime is the fallback if extraction is unavailable.
  const RAW_CACHE = "/tmp/tripreel-rawmedia.json";
  let media: RawMedia[];
  if (existsSync(RAW_CACHE) && !process.env.EXTRACT_REFRESH) {
    media = JSON.parse(readFileSync(RAW_CACHE, "utf8"));
  } else {
    const { extractMedia } = await import("../ingest/extract");
    media = await extractMedia(dir, { onProgress: (d, t) => { if (d % 50 === 0 || d === t) process.stderr.write(`  extract ${d}/${t}\r`); } });
    process.stderr.write("\n");
    writeFileSync(RAW_CACHE, JSON.stringify(media));
  }
  return ingest(chat, media, { chatName: "פארוס💙" });
}

function summary(label: string, b: StoryBrief) {
  const drop = b.events.find((e) => e.place_on === "drop");
  console.log(`\n=== ${label} ===`);
  console.log(`destination : ${b.trip.destination}`);
  console.log(`window      : ${b.trip.window.start} → ${b.trip.window.end}`);
  console.log(`vibe        : ${b.trip.vibe}`);
  console.log(`places      : ${b.places.length} (${b.places.map((p) => p.name).slice(0, 4).join(" | ")}…)`);
  console.log(`drop event  : ${drop ? drop.name + " @ " + drop.media.join(",") : "none"}`);
  console.log(`favourites  : ${b.crowd_favorites.map((c) => c.media).join(", ")}`);
  console.log(`captions    : ${b.captions.length}`);
}

async function main() {
  const { timeline, replyCounts } = await loadTimeline();
  const signals = { replyCounts, destination: "Paros" };
  console.log(`ingested ${timeline.media.length} media, ${timeline.messages.length} messages`);

  const heuristic = loadStoryBrief(await new HeuristicBriefProvider().generate(timeline, signals));
  summary("HEURISTIC (offline)", heuristic);

  // Cache the Gemini brief so we can iterate the merge/render without re-spending calls.
  const CACHE = "/tmp/tripreel-gemini-brief.json";
  let gemini: StoryBrief;
  if (existsSync(CACHE) && !process.env.GEMINI_REFRESH) {
    console.log("\n(using cached Gemini brief — set GEMINI_REFRESH=1 to recall the API)");
    gemini = loadStoryBrief(JSON.parse(readFileSync(CACHE, "utf8")));
  } else {
    console.log(`\ncalling Gemini (${MODEL}) on the photos… (this can take a minute)`);
    gemini = await new GeminiBriefProvider({ apiKey: KEY!, model: MODEL!, mediaDir: join(ASSETS, "media") })
      .generate(timeline, { replyCounts }); // no destination hint — let it infer
    writeFileSync(CACHE, JSON.stringify(gemini, null, 2));
  }
  summary(`GEMINI (${MODEL})`, gemini);

  // Hybrid = model structure ⊕ deterministic captions/favourites.
  const hybrid = loadStoryBrief(mergeBriefs(gemini, heuristic, timeline));
  summary("HYBRID (gemini ⊕ deterministic)", hybrid);
  console.log(`send-off line: ${hybrid.captions.find((c) => c.role === "send_off")?.text ?? "(none in brief)"}`);

  // Full payoff: compile the hybrid brief to an EditPlan and write render inputs.
  const plan = await new StoryEngine().plan(hybrid, { ctaUrl: "https://tripreel.app/paros" });
  const boom = plan.moments.find((m) => m.transition === "boom");
  const fileOf = (id?: string) => timeline.media.find((m) => m.id === id)?.file ?? id ?? "—";
  const sendOff = plan.moments.find((m) => m.role === "send_off");
  console.log(`\n=== HYBRID → EditPlan ===`);
  console.log(`title       : ${plan.title}`);
  console.log(`moments     : ${plan.moments.length}`);
  console.log(`drop (boom) : ${boom?.mediaId} → ${fileOf(boom?.mediaId)}${boom?.natSound ? " [nat-sound]" : ""}`);
  console.log(`send-off    : ${sendOff?.mediaId ?? "—"} | caption: ${sendOff?.caption?.text ?? "—"}`);

  const outDir = "/tmp/parosAI";
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "editplan.json"), JSON.stringify(plan, null, 2));
  const mediamap: Record<string, string> = {};
  for (const m of timeline.media) mediamap[m.id] = `media/${m.file}`;
  writeFileSync(join(outDir, "mediamap.json"), JSON.stringify(mediamap, null, 2));
  console.log(`\nwrote ${outDir}/editplan.json + mediamap.json (render with scripts/render-film.mjs)`);

  // Compile against the bundled beat map so we know exactly where the drop lands — handy
  // for rendering just that window.
  const beatPath = join(process.cwd(), "assets", "beatmaps", "default.json");
  if (existsSync(beatPath)) {
    const beats = loadBeatMap(JSON.parse(readFileSync(beatPath, "utf8"))).beats;
    const film = compileEditPlan(plan, beats);
    const seg = film.segments.find((s) => s.boom);
    console.log(`compiled: ${film.totalFrames} frames @ ${film.fps}fps` +
      (seg ? ` | drop boom at frame ${seg.startFrame} (~${(seg.startFrame / film.fps).toFixed(1)}s)` : ""));
  }

  // MUSIC-STRUCTURE FIT: take a full analyzed track, pick the catchy window sized to the
  // film with the drop on the climax (Instagram-style), schedule against it, and write the
  // music-fit render inputs (windowed map + music in-point).
  const musicMapPath = "/tmp/musicmap.json";
  if (existsSync(musicMapPath)) {
    const fullMusic = loadMusicMap(JSON.parse(readFileSync(musicMapPath, "utf8")));
    const fit = await new StoryEngine().planFitToMusic(hybrid, fullMusic, { ctaUrl: "https://tripreel.app/paros" });
    writeFileSync(join(outDir, "editplan.music.json"), JSON.stringify(fit.plan, null, 2));
    writeFileSync(join(outDir, "musicmap.window.json"), JSON.stringify(fit.music, null, 2));
    writeFileSync(join(outDir, "render-meta.json"), JSON.stringify({ musicStartSec: fit.musicStartSec }, null, 2));
    const mf = compileEditPlan(fit.plan, fit.music);
    const mb = mf.segments.find((s) => s.boom);
    console.log(`\n=== MUSIC-FIT (hybrid ⊕ ${fullMusic.durationSec}s track) ===`);
    console.log(`music in-point : ${fit.musicStartSec.toFixed(1)}s (chorus/hook, not the intro)`);
    console.log(`window length  : ${fit.music.durationSec.toFixed(1)}s = the film length`);
    console.log(`drop on climax : frame ${mb?.startFrame} (~${((mb?.startFrame ?? 0) / mf.fps).toFixed(1)}s = ${Math.round(100 * (mb?.startFrame ?? 0) / mf.totalFrames)}% in)`);
    console.log(`resolve fade   : ${mf.musicFadeFrames}f at the out-point`);
    console.log(`wrote ${outDir}/editplan.music.json + musicmap.window.json + render-meta.json`);
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
