#!/usr/bin/env tsx
// Advanced selection re-flow CLI — the worker shells to this when a Pro user edits the cut.
// Loads the persisted curation + the user's SelectionEdits, re-flows deterministically (no
// LLM call), re-fits the music highlight if a track is present, and rewrites editplan.json
// + grid.json. Render then proceeds exactly as for the first cut.
//
//   npx tsx src/cli/select.ts --dir <plan-dir> --edits <edits.json> [--musicmap <map.json>]
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import { StoryEngine } from "../story/engine";
import { applyEdits, applyZoomFocus, buildSelectionGrid, SelectionEdits } from "../story/edits";
import { Curation } from "../story/provider";
import { trimCuration, shotsForSeconds, MAX_REEL_SEC } from "../story/trim";
import { reattachCaptions, applyCaptionLedger } from "../story/captions";
import { placedTimes } from "../ingest/ingest";
import { matchCaptions, withCandidates } from "../storybrief/captionmatch";
import { loadCatalog, pickTrack, creditFor } from "../story/tracks";
import { pruneToMediaMap, validateEditPlan } from "../editplan/validate";
import { loadMusicMap } from "../editplan/beatmap";
import { compileEditPlan } from "../editplan/compile";
import { directorCut, DirectorFit } from "../story/director";
import { windowMusicMap } from "../editplan/highlight";
import type { CuratedMoment } from "../story/provider";

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const dir = arg("dir");
const editsPath = arg("edits");
const musicmapPath = arg("musicmap");
const ctaUrl = arg("cta", "https://tripreel.app");
const lengthSec = Math.max(12, Number(arg("length-sec") || 30)); // re-cut at the chosen reel length
if (!dir || !editsPath) {
  console.error("usage: select.ts --dir <plan-dir> --edits <edits.json> [--musicmap <map.json>] [--length-sec N]");
  process.exit(2);
}

// curation.json is the FULL curation (everything the AI + coverage chose); we re-trim it to the
// chosen length each re-roll, so the AI's picks fill the reel — no LLM/face re-run.
const curation: Curation = JSON.parse(readFileSync(join(dir, "curation.json"), "utf8"));
let edits: SelectionEdits = JSON.parse(readFileSync(editsPath, "utf8"));
let timeline: {
  media: { id: string; file?: string; timestamp?: string; phash?: string }[];
  messages?: unknown[];
} | null = null;
try { timeline = JSON.parse(readFileSync(join(dir, "timeline.json"), "utf8")); } catch { /* grid/order best-effort */ }
const tsOf = new Map((timeline?.media ?? []).map((m) => [m.id, m.timestamp || ""]));
// File name is the only id that survives a re-plan — the caption ledger is keyed by it.
const fileOf = new Map((timeline?.media ?? []).map((m) => [m.id, m.file || ""]));

// MOVES TAKE EFFECT HERE TOO. A re-flow never re-ingests, so the placement rule in ingest.ts — the
// one that turns "after that shot" into a timestamp — simply never ran on this path, and moving a
// shot did nothing at all until something forced a full re-plan. Apply the same rule to the
// timestamps this pass sorts by, so the move lands on the very next re-roll (~20s, no Gemini).
if (edits.placements && Object.keys(edits.placements).length && timeline) {
  // Same rule as ingest, same helper — a move drops the shot INTO the gap after its anchor.
  const idOfFile = new Map(timeline.media.map((m) => [m.file || "", m.id]));
  const timeOf = new Map<string, number>();
  for (const m of timeline.media) if (m.timestamp) timeOf.set(m.file || "", Date.parse(m.timestamp));
  const when = placedTimes(new Map(Object.entries(edits.placements)), timeOf);
  let moved = 0;
  for (const [file, at] of when) {
    const id = idOfFile.get(file);
    if (!id) continue;
    tsOf.set(id, at);
    const m = timeline.media.find((x) => x.id === id);
    if (m) m.timestamp = at;                   // in-memory only — so the strip agrees with the film
    moved++;
  }
  if (moved) console.error(`placed: ${moved} shot(s) moved between the shots they belong with`);
}

const engine = new StoryEngine();
// `--end-line` UNSET means "the user hasn't touched the sign-off"; an EMPTY string means they
// deliberately cleared it. The two must not be confused, or clearing the line would silently
// restore the previous one on the next re-roll.
const endLineArg = arg("end-line");
const endLine = (endLineArg || "").trim();
// The chosen length sizes the reel; the sign-off card rides on 2 EXTRA bars after it.
const opts: {
  length: "short"; ctaUrl?: string; targetSec: number; closingLine?: string; closingFallback?: string;
} = { length: "short", ctaUrl, targetSec: lengthSec, closingLine: endLine || undefined };

/** THE FILM ALWAYS ENDS — the ending is a property of the FILM, not of which photos were picked.
 *
 *  A hand-picked cut is a plain list of shots, so nothing in it carries the `send_off` role the
 *  plan stage assigns, and the reel just stopped: no held closing shot, no closing card. That was
 *  invisible while curation was a rare edit; the canvas flow makes EVERY first cut a curated one,
 *  so every reel would have lost its ending. The last shot chronologically is the end of the trip
 *  — hold it, and let the closing line ride on it. */
const withEnding = <T extends { moments: { role?: string }[] }>(c: T): T => {
  const ms = c.moments;
  if (!ms.length || ms.some((m) => m.role === "send_off")) return c;
  return { ...c, moments: [...ms.slice(0, -1), { ...ms[ms.length - 1], role: "send_off", energy: "warm" }] };
};

// Apply the user's exclude/pin to the FULL curation, then trim to the chosen length (the AI's
// coverage/people>scenery/spine logic), then re-fit the music so the drop stays on the climax.
// CURATED = the user hand-picked the shots in the strip (the editor then sends its whole
// selection as pins). Their selection IS the reel: no reserve top-up, no AI filling the time.
// Without this, deselecting down to 34 shots for a 90s reel pulled AI shots back in to hit the
// duration — "I picked 34 and it chose its own".
// A PIN THAT NAMES NOTHING REAL IS NOT A SHOT. applyEdits happily creates a bare moment for any
// pinned id, so a stale or placeholder id (the picker's `staged:<file>` tiles, an id from a
// timeline that has since been re-ingested) became a phantom shot in the film — with no media
// behind it, which killed the render outright. The timeline is the authority on what exists.
if (edits.pin?.length && timeline?.media?.length) {
  const real = new Set(timeline.media.map((m) => m.id));
  const keep = edits.pin.filter((id) => real.has(id));
  if (keep.length !== edits.pin.length) {
    const dropped = edits.pin.filter((id) => !real.has(id));
    console.error(`pins: ignored ${dropped.length} id(s) not in the timeline — `
      + dropped.slice(0, 5).join(", ") + (dropped.length > 5 ? ", …" : ""));
    // Their FILES are still in the reel when they were user uploads: ingest merges those into the
    // timeline under real ids and the planner prioritises them. Only the dead id goes away.
    edits = { ...edits, pin: keep };
  }
}

const curated = (edits.pin?.length ?? 0) > 0;
let edited = applyEdits(curation, edits);
// THE STRIP IS THE REEL. curation.json holds the FULL curation (~43 moments on a big trip) while
// the cut plays fewer, and `exclude` only names tiles the user switched OFF — so the moments they
// never saw in the cut quietly returned on re-roll ("I picked 34 and got shots I didn't choose").
// When the user has curated, keep EXACTLY the selection: re-apply as an exclude of everything else
// (via applyEdits, so a removed climax still gets re-picked from the kept shots).
// The PERSISTED POOL. curation.json must stay the FULL set (AI picks + everything the user ever
// pinned) — it's what future re-rolls draw from. Writing the narrowed selection back shrank it a
// little more every round until there was nothing left for the AI to fill with.
const pool = applyEdits(curation, { pin: edits.pin, captions: edits.captions });
if (curated) {
  const keep = new Set(edits.pin);
  const gone = new Set(edits.exclude ?? []);
  const removed = edited.moments.filter((m) => !keep.has(m.mediaId));
  if (removed.length) edited = applyEdits(edited, { exclude: removed.map((m) => m.mediaId), feature: edits.feature });
  // THE STRIP IS THE REEL. Once the user has gone through the tiles, an UNSELECTED tile is a
  // rejection — not an empty slot for the AI to fill. Topping up to the target length pulled in
  // shots they had deliberately left off ("it didn't pick my selected images and selected part of
  // it"), so a curated reel is now exactly the selection: no filler, no substitutions. It simply
  // runs as long as their picks make it (still capped at the 90s Instagram ceiling).
  void gone;
  console.error(`curated: reel = the ${keep.size} hand-picked shots (no AI fill)`);
}
// HYDRATE PINNED SHOTS. applyEdits creates a bare moment for a newly pinned tile ({mediaId, role,
// userPick}) — no perceptual hash, so the same-scene dedup was blind to it and a photo shared twice
// in the chat could enter the cut twice (once pinned, once AI-picked). Re-bake phash from the
// timeline for every moment missing one.
{
  const phashOf = new Map((timeline?.media ?? []).filter((m) => m.phash).map((m) => [m.id, m.phash!]));
  if (phashOf.size) {
    edited = { ...edited, moments: edited.moments.map((m) =>
      m.phash || !phashOf.has(m.mediaId) ? m : { ...m, phash: phashOf.get(m.mediaId) }) };
  }
}
// Opener title override: the user renamed the trip (e.g. "Paros" → "The Boys' Trip"). Keep the
// auto-generated date subtitle; empty keeps whatever the plan baked in.
const openTitleArg = (arg("open-title") || "").trim();
if (openTitleArg) edited = { ...edited, openTitle: { title: openTitleArg, subtitle: edited.openTitle?.subtitle } };
let cut = trimCuration(edited, shotsForSeconds(lengthSec), tsOf);

// DIRECTOR MODE — the user ordered the shots. Their `order` IS the reel: no trim to a shot budget,
// no chronological re-sort, no structural role moving the group photo they put first to the end.
// The stars land on the music (story/director.ts); everything else is one bar in the order given.
const director = edits.mode === "director" || process.argv.includes("--director");
const musicStartArg = arg("music-start");
const musicStart = edits.music_start_sec != null ? Number(edits.music_start_sec)
  : musicStartArg != null ? Number(musicStartArg) : undefined;
let directorLanded: DirectorFit["landed"] = [];
if (director && timeline) {
  const real = new Set(timeline.media.map((m) => m.id));
  const seq = (edits.order?.length ? edits.order : edits.pin ?? [])
    .filter((id, i, a) => real.has(id) && a.indexOf(id) === i);
  const stars = new Set((edits.highlights?.length ? edits.highlights : edits.feature ? [edits.feature] : [])
    .filter((id) => seq.includes(id)));
  // The planner's moment for each shot (crop focus, face span, hash) when it has one; a bare shot
  // otherwise. `edited` already carries the caption overrides and the pinned bare moments.
  const known = new Map<string, CuratedMoment>([...(edited.reserve ?? []), ...edited.moments].map((m) => [m.mediaId, m]));
  // Framing data from the upload-time face pass (plans/<job>/people.json): where to centre the
  // 9:16 crop, and how wide the faces reach (the pan across a group). A first director cut has no
  // planner moments to inherit it from, so it is read here.
  let people: { focus?: Record<string, [number, number]>; span?: Record<string, [number, number]>; byFile?: Record<string, number[]> } = {};
  try { people = JSON.parse(readFileSync(join(dir, "people.json"), "utf8")); } catch { /* no face pass */ }
  const moments: CuratedMoment[] = seq.map((id) => {
    const src = known.get(id);
    const tm = timeline!.media.find((x) => x.id === id) as { file?: string; phash?: string; width?: number; height?: number; type?: string } | undefined;
    const file = src?.file ?? tm?.file ?? "";
    const fc = src?.focusX != null ? undefined : people.focus?.[file];
    const span = src?.faceSpan ?? people.span?.[file];
    const dims = tm?.width && tm?.height ? { imgW: tm.width, imgH: tm.height } : {};
    return {
      ...(src ?? { mediaId: id, role: "journey" as const, energy: "warm" as const }),
      mediaId: id, role: "journey" as const, energy: src?.energy ?? ("warm" as const),
      mustInclude: true, userPick: true, isHighlight: stars.has(id), isDrop: false, isBuildup: false,
      phash: src?.phash ?? tm?.phash, file,
      ...(tm?.type && tm.type !== "image" ? { mediaType: tm.type as CuratedMoment["mediaType"] } : {}),
      ...(fc ? { focusX: fc[0], focusY: fc[1] } : {}),
      ...(span && dims.imgW ? { faceSpan: span, ...dims } : dims),
      peopleCount: src?.peopleCount ?? (people.byFile?.[file]?.length ?? 0),
    };
  });
  cut = { ...edited, moments };
  edited = cut;
  console.error(`director: ${moments.length} shots in your order, ${stars.size} star(s)`
    + (musicStart != null ? `, song from ${musicStart.toFixed(1)}s` : ""));
}

// Soundtrack resolution, in priority order:
//   1. a NEW uploaded track analysed this re-roll (--music-file + --music-beatmap),
//   2. a chosen catalog vibe (--vibe),
//   3. keep the reel's current track (uploaded or catalog) from the prior plan.
const musicFileOverride = arg("music-file");   // "music/custom-<job>.mp3" for a fresh upload
const beatmapOverride = arg("music-beatmap");
const catalog = loadCatalog();
// How long the reel will actually run (user picks extend it) — a shorter track truncates it.
const needSec = Math.max(lengthSec, Math.round(edited.moments.length * 2.5)) + 4;
const prevPlan = existsSync(join(dir, "editplan.json")) ? JSON.parse(readFileSync(join(dir, "editplan.json"), "utf8")) : {};
const prevMusic: string | undefined = prevPlan.music;
// The trip's own title is the closing card when nobody wrote a sign-off — the same fallback the
// plan stage passes. Without it a re-flowed reel ended on a hard cut to black.
opts.closingFallback = edited.openTitle
  ? `${edited.openTitle.title}${edited.openTitle.subtitle ? ` · ${edited.openTitle.subtitle}` : ""}`
  : undefined;
if (endLineArg === undefined && typeof prevPlan.closingLine === "string" && prevPlan.closingLine.trim()) {
  opts.closingLine = prevPlan.closingLine;   // the reel's existing sign-off survives a re-cut
}
const vibe = arg("vibe");

let track = null as ReturnType<typeof pickTrack>;
let plannedMusic: string | undefined;
let plannedCredit: string | undefined;
let beatmapFile = musicmapPath;
const trackId = arg("track");
if (musicFileOverride) {
  plannedMusic = musicFileOverride; beatmapFile = beatmapOverride || musicmapPath;
} else if (trackId) {
  track = pickTrack(catalog, { trackId });   // the user picked an exact track in the editor
} else if (vibe && vibe !== "upload" && vibe !== "ai") {
  // An explicit vibe the user chose overrides the reel's current track.
  track = pickTrack(catalog, { vibe, needSec });
} else if (prevMusic && prevMusic.startsWith("music/custom-")) {
  plannedMusic = prevMusic; // keep the existing uploaded track
  beatmapFile = join("assets", "beatmaps", basename(prevMusic).replace(/\.mp3$/, ".json"));
} else if (prevMusic) {
  track = catalog.find((t) => t.id === basename(prevMusic).replace(/\.mp3$/, "")) || null;
}
// A FIRST DIRECTOR CUT has no prior plan to inherit a track from, and "ai" (no preference) used to
// resolve to nothing — the plan then carried an empty music path and Remotion died fetching "/public/".
// Pick the catalog's default the way plan.ts would.
if (!track && !plannedMusic) track = pickTrack(catalog, { vibe: vibe && vibe !== "upload" ? vibe : undefined, needSec });
if (track) { plannedMusic = `music/${track.file}`; plannedCredit = creditFor(track); beatmapFile = join("assets", "beatmaps", track.beatmap); }

let plan: import("../editplan/types").EditPlan;
let musicStartSec = 0;
let music: Parameters<typeof compileEditPlan>[1] | undefined;
let rebuild = () => engine.compose(withEnding(cut), opts);
if (beatmapFile && existsSync(beatmapFile)) {
  const full = loadMusicMap(JSON.parse(readFileSync(beatmapFile, "utf8")));
  const closingBars = (opts.closingLine?.trim() || opts.closingFallback?.trim()) ? 2 : 0;
  const fitOnce = () => {
    if (director) {
      const f = directorCut(cut, full, { startSec: musicStart, closingBars });
      music = windowMusicMap(f.music, { startSec: f.startSec, endSec: f.endSec });
      musicStartSec = f.startSec; directorLanded = f.landed;
      return engine.compose(f.curation, opts);
    }
    const fit = engine.fitCurationToMusic(withEnding(cut), full, opts);
    music = fit.music; musicStartSec = fit.musicStartSec;
    return fit.plan;
  };
  rebuild = fitOnce;
  plan = fitOnce();
  // Hit the requested length HERE too — this is the path the editor uses when you change length,
  // so it matters more than the first cut. A shot is one bar (240/bpm), so a fixed seconds-per-shot
  // estimate lands 90s on one track and 65s on a faster one. Compile (deterministic, milliseconds,
  // no Gemini), read the real duration, adjust the shot count, recompile. Same loop as plan.ts.
  // The user's own picks EXTEND the reel — trimCuration keeps them on top of the AI's budget. The
  // duration we aim at grows with them, or this loop would trim the AI's selection to make room and
  // quietly undo that.
  const userPickCount = edited.moments.filter((m) => m.userPick).length;
  const tolerance = Math.max(3, lengthSec * 0.06);
  for (let pass = 0; pass < (director ? 0 : 4); pass++) {
    const film = compileEditPlan(plan, music!);
    const dur = film.totalFrames / film.fps;
    const perShot = dur / Math.max(1, cut.moments.length);
    // Same contract as plan.ts: the closing card extends a 30/60 reel (photos keep the full chosen
    // length) but stays inside the 90s Instagram cap.
    const cardSec = (film.segments.find((sg) => sg.closingLine)?.durationFrames ?? 0) / film.fps;
    const effTarget = Math.min(lengthSec + cardSec, MAX_REEL_SEC);
    const goal = effTarget + userPickCount * perShot;
    if (Math.abs(dur - goal) <= tolerance) {
      if (pass) console.error(`length: ${dur.toFixed(1)}s for ${lengthSec}s target (${cut.moments.length} shots, ${pass} pass${pass > 1 ? "es" : ""})`);
      break;
    }
    const want = Math.max(6, Math.round((cut.moments.length - userPickCount) * (effTarget / Math.max(0.1, dur - userPickCount * perShot))));
    if (want === cut.moments.length - userPickCount) break;
    // Longer than the AI named? Draw from the reserve the plan stage persisted, so changing length
    // in the EDITOR can reach the same durations the first cut can.
    if (!curated && want > edited.moments.length) {
      const have = new Set(edited.moments.map((m) => m.mediaId));
      const extras = (edited.reserve ?? []).filter((r) => !have.has(r.mediaId)).slice(0, want - edited.moments.length);
      if (!extras.length) { console.error(`length: ${dur.toFixed(1)}s — only ${edited.moments.length} shots available for ${lengthSec}s`); break; }
      edited = { ...edited, moments: [...edited.moments, ...extras] };
      console.error(`topped up +${extras.length} from reserve`);
    }
    cut = trimCuration(edited, want, tsOf);
    plan = fitOnce();
  }
} else {
  plan = engine.compose(withEnding(cut), opts);
}

// The captions this reel has already earned (plans/<job>/captions.json, written by the planner's
// dedicated caption run). A re-flow has no Gemini and no images — but it doesn't need them: the
// judgement was made once, keyed by file name, and simply applies to whatever shots the user's
// selection ends up playing.
{
  const before = cut.moments.filter((m) => m.caption?.text).length;
  cut = applyCaptionLedger(cut, dir, fileOf);
  const after = cut.moments.filter((m) => m.caption?.text).length;
  if (after > before) console.error(`captions: ${after - before} restored from the reel's ledger`);
}

const outDir = dir as string;   // narrowing doesn't survive into the closure below
async function finish() {
  // THE CAPTION RUN, FOR THE CUT THE USER ACTUALLY CHOSE.
  //
  // The planner runs this against the AI's cut. A reel someone hand-picked was never asked the
  // question at all — so a 36-shot curated reel played with ONE message while five more sat in the
  // trip unheard. The chat is the whole differentiator; it can't be a side-effect of agreeing with
  // the AI's selection. Needs --media-dir (the worker supplies the chosen shots' pictures); without
  // it this is skipped and the ledger still applies whatever was decided before.
  const mediaDir = arg("media-dir");
  const capKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (mediaDir && capKey && timeline?.messages) {
    const silent = cut.moments.filter((m) => !m.caption?.text);
    const shots = withCandidates(
      silent.map((m) => ({ mediaId: m.mediaId, file: fileOf.get(m.mediaId) ?? "", timestamp: tsOf.get(m.mediaId) }))
        .filter((sh) => sh.file && existsSync(join(mediaDir, sh.file))),
      timeline as never,
    );
    if (shots.length) {
      try {
        const late = await matchCaptions(shots, timeline as never, {
          apiKey: capKey,
          model: process.env.GEMINI_MODEL || "gemini-pro-latest",
          fallbackModel: process.env.GEMINI_FALLBACK_MODEL || "gemini-flash-latest",
          thinkingBudget: process.env.GEMINI_THINKING_BUDGET ? Number(process.env.GEMINI_THINKING_BUDGET) : 2048,
          mediaDir,
        });
        const spoken = new Set(cut.moments.map((m) => m.caption?.text).filter(Boolean));
        let added = 0;
        if (late.size) {
          cut = { ...cut, moments: cut.moments.map((m) => {
            const hit = m.caption?.text ? undefined : late.get(m.mediaId);
            if (!hit || spoken.has(hit.text)) return m;
            spoken.add(hit.text); added++;
            return { ...m, caption: { media: m.mediaId, text: hit.text, sender: hit.sender } };
          }) };
        }
        // The plan was compiled BEFORE this ran, so a caption added here has to be recompiled in —
      // otherwise the ledger grows, the log says +7, and the film still plays silent.
      if (added) plan = rebuild();
      console.error(`caption run on your cut: +${added} message(s) on ${shots.length} silent shot(s)`);
        // Grow the ledger so this judgement is never made twice.
        if (added) {
          const ledgerPath = join(outDir, "captions.json");
          let ledger: Record<string, { text: string; sender?: string }> = {};
          try { ledger = JSON.parse(readFileSync(ledgerPath, "utf8")); } catch { /* first time */ }
          for (const m of cut.moments) {
            const f = fileOf.get(m.mediaId), t = m.caption?.text;
            if (f && t) ledger[f] = { text: t, sender: m.caption?.sender };
          }
          writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
        }
      } catch (e) {
        console.error(`caption run: skipped (${e instanceof Error ? e.message : e})`);
      }
    }
  }


  // LAST, once the shot list can no longer change: give the cut shots back their chat messages.
  // Everything above is free to drop a captioned photo (the length loop, and above all the user's
  // own curation) — doing this any earlier just gets undone, which is how a hand-picked 36-shot
  // reel ended up carrying a single caption.
  {
    const withCaptions = reattachCaptions(cut, pool, tsOf);
    if (withCaptions !== cut) { cut = withCaptions; plan = rebuild(); }
  }
  if (plannedMusic) { plan.music = plannedMusic; plan.musicCredit = plannedCredit; }

  // LAST GATE BEFORE THE PLAN IS PERSISTED: every shot must resolve to a file. A dead shot used to
  // travel all the way to Remotion and kill a 90-second render with `undefined.startsWith(...)`
  // (and the user's reel with it); now it is dropped here, loudly, seconds after it appears — and
  // the film is recompiled from what survives so the music still fits the cut.
  {
    const mmPath = join(outDir, "mediamap.json");
    if (existsSync(mmPath)) {
      const mediaMap: Record<string, string> = JSON.parse(readFileSync(mmPath, "utf8"));
      const pruned = pruneToMediaMap(plan, mediaMap);
      if (pruned !== plan) {
        // Rebuilding from the surviving shots keeps the beat grid honest — the drop, the phrasing
        // and the closing card are all re-fitted rather than left pointing at gaps.
        cut = { ...cut, moments: cut.moments.filter((m) => mediaMap[m.mediaId]) };
        plan = rebuild();
        if (plannedMusic) { plan.music = plannedMusic; plan.musicCredit = plannedCredit; }
      }
      validateEditPlan(plan, mediaMap);   // belt and braces: nothing dead may survive the prune
    }
  }

  // TRULY LAST: after every `rebuild()` this plan will ever go through. A first version of this
  // applied zoomFocus BEFORE the prune-and-rebuild gate above, and the rebuild (which recomposes
  // `plan` from `cut` whenever anything got pruned) silently discarded it — the point reached the
  // database, the grid showed it as set, and the render never had it. Nothing may run after this.
  if (edits.zoom_focus && timeline) plan = { ...plan, moments: applyZoomFocus(plan.moments, edits.zoom_focus, timeline) };

  writeFileSync(join(outDir, "editplan.json"), JSON.stringify(plan, null, 2));
  // Persist the POOL, not the played cut — so the next re-roll can still draw AI shots to fill a
  // longer reel. What the user chose lives in edits_json and is re-applied each round.
  writeFileSync(join(outDir, "curation.json"), JSON.stringify(curated ? pool : edited, null, 2));
  if (music) writeFileSync(join(outDir, "musicmap.json"), JSON.stringify(music, null, 2));
  // The COMPILED film — the browser plays this live via @remotion/player (the same composition the
  // mp4 renders from), so a re-roll shows up in seconds instead of waiting on ffmpeg.
  if (music) writeFileSync(join(outDir, "film.json"), JSON.stringify(compileEditPlan(plan, music), null, 2));
  writeFileSync(join(outDir, "render-meta.json"), JSON.stringify({ musicStartSec, planVersion: Date.now() }, null, 2));
  if (timeline) {
    const grid = buildSelectionGrid(timeline as never, cut, plan.moments.map((m: { mediaId: string }) => m.mediaId));
    if (director) {
      // In the user's order, not the trip's: the number on a tile is where it plays.
      const at = new Map(plan.moments.map((m: { mediaId: string }, i: number) => [m.mediaId, i]));
      grid.sort((a, b) => (at.get(a.mediaId) ?? 1e9) - (at.get(b.mediaId) ?? 1e9));
    }
    writeFileSync(join(outDir, "grid.json"), JSON.stringify(grid, null, 2));
  }

  console.error(`re-flowed: ${plan.moments.length}/${edited.moments.length} moments at ~${lengthSec}s, drop=${plan.moments.find((m) => m.transition === "boom")?.mediaId ?? "none"}`);
  if (director && directorLanded.length) {
    console.error("director: stars → " + directorLanded.map((l) => `${l.mediaId}@${l.atSec}s ${l.accent}${l.extraBars ? ` (+${l.extraBars} bar${l.extraBars > 1 ? "s" : ""})` : ""}`).join(", "));
  }
}
finish().catch((e) => { console.error(e); process.exit(1); });
