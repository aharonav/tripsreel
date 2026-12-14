#!/usr/bin/env tsx
// Plan CLI — the worker shells to this to turn a raw export into a render contract:
//   chat.txt + media dir → [ingest → StoryBrief → Story Engine] → editplan.json + mediamap.json
// Run via `npx tsx src/cli/plan.ts --chat … --media-dir … --out …`. The byte-level signal
// extraction is deliberately light here (filename + mtime); EXIF/ffprobe/blur are an
// optional adapter — the deterministic pipeline is what matters.
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import { ingest, RawMedia } from "../ingest/ingest";
import { includedMedia } from "../ingest/timeline";
import { StoryIntelligence } from "../storybrief/intelligence";
import { HybridBriefProvider } from "../storybrief/providers/hybrid";
import { GeminiBriefProvider, selectCandidateImages } from "../storybrief/providers/gemini";
import { matchCaptions, withCandidates } from "../storybrief/captionmatch";
import { findHero } from "../storybrief/hero";
import { StoryEngine } from "../story/engine";
import { CuratedMoment } from "../story/provider";
import { buildSelectionGrid } from "../story/edits";
import { loadMusicMap } from "../editplan/beatmap";
import { compileEditPlan } from "../editplan/compile";
import { trimCuration, markBuildup, shotsForSeconds, MAX_REEL_SEC } from "../story/trim";
import { pruneToMediaMap, validateEditPlan } from "../editplan/validate";
import { reattachCaptions } from "../story/captions";
import { pickCelebrationHero } from "../story/celebration";
import { pickHero, scoreHero, type HeroSignals } from "../story/heropick";
import { loadCatalog, pickTrack, creditFor } from "../story/tracks";
import { selectGrammar, tierForSeconds, MusicProfile, EditGrammar } from "../story/grammar";
import { classifyArchetype, HeuristicArchetypeClassifier, ArchetypeClassification } from "../story/archetype";

// How many photos the brief SEES as real images. With PHOTO_INDEX=1 every other eligible photo is
// still selectable via its text description, so this cap stops being the ceiling on the reel.
const MAX_IMAGES = Number(process.env.GEMINI_MAX_IMAGES) || 64;

// Story Intelligence: when a Gemini key is configured, use the multimodal HYBRID provider
// (model story-structure ⊕ deterministic captions/favourites); otherwise the offline
// heuristic. The provider name never leaks past this point (the moat boundary).
function storyIntelligence(mediaDir: string): StoryIntelligence {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  // Pro primary (best selection quality). Flash is the fallback — it's lighter, so it often
  // completes where Pro times out; the deterministic heuristic is the last resort only.
  const model = process.env.GEMINI_MODEL || "gemini-pro-latest";
  const fallbackModel = process.env.GEMINI_FALLBACK_MODEL || "gemini-flash-latest";
  // Tune with GEMINI_THINKING_BUDGET (env) to find the speed↔quality sweet spot without redeploying.
  const thinkingBudget = process.env.GEMINI_THINKING_BUDGET ? Number(process.env.GEMINI_THINKING_BUDGET) : 512;
  // How many photos the model SEES. This is the real ceiling on the curated pool: the journey is
  // built from the places the model names, and it can only name photos it was shown. A 90s reel
  // needs ~36 shots, and only some of what it sees survives curation — so show it enough.
  const maxImages = MAX_IMAGES;
  if (key) {
    return new StoryIntelligence(new HybridBriefProvider({
      // BRIEF_COLLAGE=1 → send every trip photo as ONE labelled contact sheet instead of a 64-photo
      // sample. Measured on a 251-photo trip: same wall clock, ~8.5x fewer input tokens, and the
      // model sees 100% of the trip instead of 27%. Off by default until the reels are compared.
      structure: new GeminiBriefProvider({ apiKey: key, model, fallbackModel, thinkingBudget, maxImages, mediaDir,
        collage: process.env.BRIEF_COLLAGE === "1" }),
    }));
  }
  return new StoryIntelligence(); // deterministic fallback
}

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const chatPath = arg("chat");
const mediaDir = arg("media-dir");
const musicmapPath = arg("musicmap"); // optional: enables music-structure fit (highlight + schedule)
const outDir = arg("out", ".")!;
// CAPTIONS ARE DECIDED ONCE. Every re-plan re-ran Gemini's story pass, which re-judges each
// proximity caption from scratch — so a line that made the reel ("קים ג׳ונג ? זה אתה ?") was
// deleted on the next run, and the user watched a message they liked disappear. The counts drift
// run to run (6 kept, then 4). Anything that has already earned its place is carried forward and
// never re-judged; the model is only asked about photos it hasn't ruled on yet. Keyed by FILE
// NAME, because adding photos renumbers every media id.
const CAPTIONS_FILE = "captions.json";
type KeptCaption = { text: string; sender?: string };
const keptCaptions: Record<string, KeptCaption> = (() => {
  try { return JSON.parse(readFileSync(join(outDir, CAPTIONS_FILE), "utf8")); } catch { return {}; }
})();
const publicPrefix = arg("media-prefix", "media"); // how the renderer's staticFile resolves
const destination = arg("destination");
const ctaUrl = arg("cta", "https://tripreel.app");
const endLine = (arg("end-line") || "").trim();  // the group's sign-off (its own closing card)
// Filenames the USER added from their camera roll ("add photos"). They asked for these explicitly,
// so they outrank anything the AI picked when slots are scarce.
const addedFiles = new Set((arg("added") || "").split(",").map((f) => f.trim()).filter(Boolean));
// Tap-to-place: {"added.jpg": "IMG-20260603-WA0024.jpg"} — an added photo and the shot it follows.
// Keyed by FILE NAME on both sides: media ids are renumbered by every re-plan, filenames aren't.
const placeAfter = new Map<string, string>(Object.entries(((): Record<string, string> => {
  const raw = arg("placements");
  if (!raw) return {};
  try { return JSON.parse(existsSync(raw) ? readFileSync(raw, "utf8") : raw); }
  catch { console.error("placements: unreadable — ignoring"); return {}; }
})()));
if (!chatPath || !mediaDir) {
  console.error("usage: plan.ts --chat <_chat.txt> --media-dir <dir> --out <dir> [--destination X] [--cta url]");
  process.exit(2);
}

const chatText = readFileSync(chatPath, "utf8");
const useExtract = process.argv.includes("--extract");

// Build RawMedia signals. Default is light (filename + mtime). With --extract, run the real
// adapter (EXIF/blur/screenshot/dup + video loudness → voice-worth) — loaded dynamically so
// the default path never requires sharp/exifr/ffprobe.
async function buildRawMedia(): Promise<RawMedia[]> {
  if (useExtract) {
    const { extractMedia } = await import("../ingest/extract");
    // Gemini voice confirmation is opt-in (GEMINI_VOICE=1) — it fires a call per voice-worth
    // clip and is too slow for the default path; loudness is the standing heuristic.
    const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    const classifier = (process.env.GEMINI_VOICE === "1" && key)
      ? new (await import("../ingest/voice")).GeminiVoiceClassifier({ apiKey: key, model: process.env.GEMINI_MODEL || "gemini-pro-latest" })
      : undefined;
    const raw = await extractMedia(mediaDir!, { classifier, concurrency: 8 });
    // Tag the user's own uploads so nothing downstream can quietly hide them (see below).
    return raw.map((rm) => (addedFiles.has(rm.file) ? { ...rm, source: "upload" as const } : rm));
  }
  return readdirSync(mediaDir!).filter((f) => !f.startsWith(".")).map((f) => {
    const st = statSync(join(mediaDir!, f));
    return { file: basename(f), source: addedFiles.has(basename(f)) ? "upload" as const : "whatsapp" as const,
      mtime: new Date(st.mtimeMs).toISOString() };
  });
}

// Keep only the biggest date cluster (a gap > 3 days starts a new cluster) → the trip itself,
// dropping isolated pre-trip planning photos and the post-trip tail.
// Opener title from the trip itself: the place (first part of the destination) + the date range.
// Rendered as a transparent overlay on the opening seconds — no friend count, by design.
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function buildOpenTitle(dest: string | undefined, startISO: string | undefined, endISO: string | undefined): { title: string; subtitle?: string } | undefined {
  const place = (dest || "").split(/[,·|–—-]/)[0].trim();
  if (!place || /your trip/i.test(place)) return undefined;   // no real destination → skip the opener
  let subtitle: string | undefined;
  const s = startISO ? new Date(startISO) : null;
  const e = endISO ? new Date(endISO) : null;
  if (s && !isNaN(s.getTime())) {
    const ey = e && !isNaN(e.getTime()) ? e.getFullYear() : s.getFullYear();
    const em = e && !isNaN(e.getTime()) ? e.getMonth() : s.getMonth();
    if (s.getFullYear() === ey && s.getMonth() === em) subtitle = `${MONTHS[s.getMonth()]} ${s.getFullYear()}`;
    else if (s.getFullYear() === ey) subtitle = `${MONTHS[s.getMonth()].slice(0, 3)}–${MONTHS[em].slice(0, 3)} ${ey}`;
    else subtitle = `${MONTHS[s.getMonth()].slice(0, 3)} ${s.getFullYear()} – ${MONTHS[em].slice(0, 3)} ${ey}`;
  }
  return { title: place, subtitle };
}

function tripCluster<T extends { mediaId: string }>(moments: T[], tsOf: Map<string, string>): T[] {
  const withT = moments.map((m) => ({ m, d: tsOf.get(m.mediaId) || "" })).filter((x) => x.d);
  if (withT.length < 4) return moments;
  withT.sort((a, b) => a.d.localeCompare(b.d));
  const clusters: { m: T; d: string }[][] = [];
  let cur = [withT[0]];
  for (let i = 1; i < withT.length; i++) {
    const gapDays = (Date.parse(withT[i].d) - Date.parse(withT[i - 1].d)) / 86400000;
    if (gapDays > 3) { clusters.push(cur); cur = [withT[i]]; } else cur.push(withT[i]);
  }
  clusters.push(cur);
  const best = clusters.reduce((a, b) => (b.length > a.length ? b : a));
  const keep = new Set(best.map((x) => x.m.mediaId));
  const trimmed = moments.filter((m) => keep.has(m.mediaId));
  return trimmed.length >= 3 ? trimmed : moments;
}

// Stage timings — so a slow plan can be diagnosed from the worker log without re-running it.
const T0 = Date.now();
const lap = (stage: string) => console.error(`⏱ ${stage} +${((Date.now() - T0) / 1000).toFixed(1)}s`);

async function main() {
  const rawMedia = await buildRawMedia();
  lap("extract (exif/blur/ffprobe)");
  // v1 default: reels are photo-only. Videos are gated out here (picking the right clip in-point +
  // beat-fitting is unsolved — see docs). Set INCLUDE_VIDEO=1 to bring them back once that's built.
  const { DEFAULT_GATE } = await import("../ingest/media");
  const gate = { ...DEFAULT_GATE, skipVideo: process.env.INCLUDE_VIDEO !== "1" };
  // AI PLACEMENT. Added photos have no capture time, so ingest would put every one of them at the
  // end of the trip (measured: 13 uploads became shots 26-34, a clump in the tail). Ask the model
  // which moment each belongs to BEFORE ingest, so its answer is just a timestamp and everything
  // downstream — chronological order, the strip, the cut — needs no special case. The user's own
  // tap-to-place always wins; anything the model can't place still falls back to the end.
  const placeKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (placeKey && addedFiles.size && mediaDir) {
    const undated = rawMedia.filter((m) => addedFiles.has(m.file) && !m.exifTimestamp);
    const trip = rawMedia.filter((m) => !addedFiles.has(m.file) && (m.exifTimestamp || m.mtime));
    const toPlace = undated.filter((m) => !placeAfter.has(m.file));   // never override a manual choice
    if (toPlace.length && trip.length) {
      const { placeAddedPhotos } = await import("../storybrief/place");
      const guess = await placeAddedPhotos(
        toPlace.map((m) => ({ file: m.file })),
        trip.map((m) => ({ file: m.file, timestamp: m.exifTimestamp || m.mtime })),
        { apiKey: placeKey, mediaDir },
      );
      for (const [file, anchor] of guess) placeAfter.set(file, anchor);
      console.error(`placement: ${guess.size}/${toPlace.length} added photo(s) placed by the model` +
        (guess.size < toPlace.length ? ` (${toPlace.length - guess.size} stay at the end)` : ""));
    }
  }
  const { timeline, replyCounts } = ingest(chatText, rawMedia, { chatName: destination, gate, protectFiles: addedFiles, placeAfter });
  lap("ingest");
  const si = storyIntelligence(mediaDir!);
  console.error(`story intelligence: ${si.providerName}`);

  // ── STORY PASS (caption matching), run CONCURRENTLY with the brief ──────────────────────────
  // Ingest pairs a message to a photo by TIME PROXIMITY, which is dumb: whatever was said near a
  // photo lands on it ("we just followed the pin on Google Maps" over a poolside shot). This pass
  // LOOKS at each photo beside the messages around it and picks the one that actually belongs — or
  // none. It selects by message number; we resolve the verbatim text, so captions stay in the
  // group's own language and nothing is invented.
  //
  // It needs only photos + messages — NOT the curation — so it rides alongside the brief instead of
  // adding ~20s to the end. Same reaction-weighted candidate set as the brief, which is exactly the
  // photos that drew replies (i.e. the only ones that can carry a caption).
  const geminiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  const capShots = geminiKey
    ? withCandidates(
        selectCandidateImages(timeline, { replyCounts, destination }, 40)
          .map((m) => ({ mediaId: m.id, file: m.file, timestamp: m.timestamp })),
        timeline,
      )
    : [];
  const judged = new Set(capShots.map((s) => s.mediaId));

  // HERO detection — a focused, low-temperature "which photo is the climax?" pass. It's now only a
  // FALLBACK (the in-trip celebration reply is the primary hero signal), so keep it LIGHT: fewer
  // images + a low thinking budget, so this 3rd parallel call stays on Pro (best visual judgement)
  // without adding the load that pushed the Pro brief into a timeout (which stalled the plan ~183s).
  const heroShots = geminiKey
    ? selectCandidateImages(timeline, { replyCounts, destination }, 44).map((m) => ({ mediaId: m.id, file: m.file }))
    : [];

  // PHOTO INDEX (PHOTO_INDEX=1) — describe EVERY eligible photo with parallel Flash, then hand that
  // text index to the brief alongside the images. The brief can only name photos it was shown, so
  // the image cap was silently deciding the reel (64 of 236 here). This lifts that without giving up
  // Pro's visual judgement on the shots it actually sees. It must finish BEFORE the brief starts, so
  // unlike the other passes it is NOT free — measured ~4s on 236 photos.
  let photoIndexText: string | undefined;
  // Vision notes live past the describe block: the hero rule below needs the celebration flags.
  let photoNotes = new Map<string, import("../storybrief/describe").PhotoNote>();
  if (geminiKey && process.env.PHOTO_INDEX === "1") {
    const { describeAll, photoIndex } = await import("../storybrief/describe");
    const all = includedMedia(timeline)
      .filter((m) => m.type === "image" && m.timestamp)
      .sort((a, b) => a.timestamp!.localeCompare(b.timestamp!))
      .map((m) => ({ mediaId: m.id, file: m.file }));
    const notes = await describeAll(all, { apiKey: geminiKey, mediaDir: mediaDir! });
    photoNotes = notes;
    const shown = new Set(selectCandidateImages(timeline, { replyCounts, destination }, MAX_IMAGES).map((m) => m.id));
    if (notes.size) photoIndexText = photoIndex(all, notes, shown);
  }

  const [brief, captionMap, heroId] = await Promise.all([
    si.brief(timeline, { replyCounts, destination, photoIndex: photoIndexText }),
    capShots.length
      ? matchCaptions(capShots, timeline, {
          apiKey: geminiKey!,
          model: process.env.GEMINI_MODEL || "gemini-pro-latest",
          fallbackModel: process.env.GEMINI_FALLBACK_MODEL || "gemini-flash-latest",
          thinkingBudget: process.env.GEMINI_THINKING_BUDGET ? Number(process.env.GEMINI_THINKING_BUDGET) : 2048,
          mediaDir: mediaDir!,
        }).catch((e) => {
          console.error(`story pass: skipped (${e instanceof Error ? e.message : e}) — keeping proximity captions`);
          return null;   // null (not empty map) ⇒ apply nothing, so a failure never DROPS captions
        })
      : Promise.resolve(null),
    heroShots.length
      ? findHero(heroShots, timeline, {
          apiKey: geminiKey!,
          // Pro (best visual judgement) but with a LOW thinking budget so it stays fast — a focused
          // single-answer task doesn't need deep reasoning. Fewer images too. No fallback: on failure
          // it returns null and the celebration-reply signal / brief's own drop stands.
          model: process.env.GEMINI_MODEL || "gemini-pro-latest",
          thinkingBudget: 256,
          mediaDir: mediaDir!,
        }).catch(() => null)
      : Promise.resolve(null),
  ]);
  if (captionMap) console.error(`story pass: ${captionMap.size}/${capShots.length} photos captioned`);
  if (heroId) console.error(`hero moment (AI): ${heroId}`);
  lap("gemini (brief ∥ story pass ∥ hero)");

  // If a MusicMap is supplied: fit the edit to the track — pick the catchy highlight window
  // (chorus/hook, "פזמון") sized to the film with the drop on the climax, and schedule
  // against it. The renderer starts the bed at the highlight in-point.
  const engine = new StoryEngine();
  // Curate the FULL pool at the LARGEST size (long → up to 36 journey moments): it's persisted as
  // curation.json and re-trimmed to any length on re-roll, so a 60/90s re-roll has enough shots.
  // The initial cut still trims to the chosen length below (default ~30s), so the default is unchanged.
  let curation = await engine.curate(brief, { length: "long", ctaUrl });
  const tsOf = new Map(timeline.media.map((m) => [m.id, m.timestamp || ""]));

  // Trim to the actual trip: split the picked moments into date clusters (a gap > 3 days
  // starts a new cluster) and keep the biggest one — drops pre-trip planning photos and the
  // post-trip tail so the reel is just the trip itself.
  curation = { ...curation, moments: tripCluster(curation.moments, tsOf) };

  // Face coverage + group-photo ending both use the face analysis (scripts/face_people.py).
  // It runs CONCURRENTLY with the brief above; it's almost always finished by now, but wait
  // briefly for the file in case the brief was unusually fast.
  const peoplePath = arg("people");
  let people: { people: number; byFile: Record<string, number[]>; personFiles: Record<string, string[]>; focus?: Record<string, [number, number]> } | null = null;
  if (peoplePath) {
    // Wait for face detection to finish (it runs concurrently). 45s covers the slower InsightFace
    // pass (~54s from its start, most of which overlaps the brief) even when the brief is fast. With
    // YuNet (~10s) people.json is always ready by here, so this never actually blocks.
    const deadline = Date.now() + 45000;
    while (!existsSync(peoplePath) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 300));
    try { if (existsSync(peoplePath)) people = JSON.parse(readFileSync(peoplePath, "utf8")); } catch { people = null; }
  }
  if (people) {
    const { applyPeopleCoverage } = await import("../story/coverage");
    const cov = applyPeopleCoverage(curation, people, timeline);
    curation = cov.curation;
    console.error(`face coverage: ${people.people} people detected, +${cov.added} shots to include everyone`);
  }

  // Chronological order: tell the trip in time order (arrival → … → goodbye).
  curation = {
    ...curation,
    moments: [...curation.moments].sort((a, b) => (tsOf.get(a.mediaId) || "").localeCompare(tsOf.get(b.mediaId) || "")),
  };

  // End on everyone: close HELD on the photo with the MOST of the crew in it. Draw from ALL
  // photos (even ones trimmed from the cut — every media id is in the mediamap, so a
  // non-"included" file still renders), and break ties toward the CORE team (people who recur
  // across the trip) so the closer is the real group, not a random crowd.
  if (people) {
    const byFile = people.byFile as Record<string, number[]>;
    const coreCount: Record<number, number> = {}; // how many photos each person appears in
    for (const ids of Object.values(byFile)) for (const id of ids) coreCount[id] = (coreCount[id] || 0) + 1;
    let best: { gid: string; n: number; score: number } | null = null;
    for (const [f, ids] of Object.entries(byFile)) {
      const m = timeline.media.find((x) => x.file === f);
      if (!m) continue;
      const score = ids.length + 0.15 * ids.reduce((s, id) => s + Math.min(coreCount[id] || 0, 8), 0);
      if (!best || ids.length > best.n || (ids.length === best.n && score > best.score)) best = { gid: m.id, n: ids.length, score };
    }
    // How many people are in whatever the brief chose as the send-off right now.
    const curSend = curation.moments.find((m) => m.role === "send_off");
    const curFile = curSend ? timeline.media.find((x) => x.id === curSend.mediaId)?.file : undefined;
    const curPeople = curFile ? (byFile[curFile]?.length ?? 0) : 0;
    // Use the best people photo as the closer when it's a real group (2+), OR whenever the brief's
    // current ending has FEWER people — so the reel never ends on food, an empty room or scenery
    // while a photo of the crew exists. (Was >=3 only, which let a zucchini dish close the film when
    // face detection found no 3-person shot.)
    if (best && best.n >= 1 && (best.n >= 2 || best.n > curPeople)) {
      const closer: CuratedMoment = { mediaId: best.gid, role: "send_off", energy: "warm", mustInclude: true };
      // Exactly ONE send-off shot (this group photo). Demote any earlier send-off-role moment to a
      // normal journey shot — its caption keeps role:"send_off", so the closing LINE still comes
      // from it. Two send-offs was starving the beat budget and cramming the tail. Also drop the CTA
      // title card so the film closes on everyone (the share/CTA lives on the clip page).
      curation = {
        ...curation,
        moments: [
          ...curation.moments
            .filter((m) => m.mediaId !== best!.gid)
            .map((m) => (m.role === "send_off" ? { ...m, role: "journey" as const } : m)),
          closer,
        ],
        endTitle: undefined,
      };
      console.error(`group-photo ending: ${best.n} people (core-weighted, from all photos)`);
    }
  }

  // THE DROP (hero) — pick the climax the reel builds to, two signals in priority order:
  //   1. TEXTUAL: a shot the group celebrated ON — a "mazel tov / happy birthday / 🎂" reply —
  //      restricted to shots IN THE TRIP (pre-trip congrats are already gone via tripCluster). This
  //      is the most reliable birthday signal and it pins the EXACT shot.
  //   2. VISUAL: the AI hero pass, as a fallback when there's no such reply. (It's steadier than the
  //      brief's drop, but with many images it can misattribute an id to a neighbour, so it's only
  //      the fallback.) Either way the user can re-pick with ★.
  const inCut = new Set(curation.moments.map((m) => m.mediaId));
  // The trip's DATE WINDOW, taken from the moments that survived tripCluster. We can't require the
  // shot to already be in the cut (that's the bug being fixed here), but we must still reject
  // pre-trip congrats — so bound by day, inclusive of the first and last curated day.
  const curDays = curation.moments.map((m) => (tsOf.get(m.mediaId) || "").slice(0, 10)).filter(Boolean).sort();
  const firstDay = curDays[0] ?? "", lastDay = curDays[curDays.length - 1] ?? "";
  const inTrip = (id: string) => {
    const d = (tsOf.get(id) || "").slice(0, 10);
    return !!d && d >= firstDay && d <= lastDay;
  };

  // WHAT DID THE GROUP TALK ABOUT? Gather every in-trip photo's chat replies, its vision flag and
  // whether the hero pass named it, and score them together (src/story/heropick.ts). Reactions are
  // the rule — they work for a summit or a proposal as well as a birthday, in any language — and
  // the celebration words and cake/toast flags only break near-ties.
  const signals = new Map<string, HeroSignals>();
  const bump = (id: string): HeroSignals => {
    let s = signals.get(id);
    if (!s) { s = { replies: [], celebrationFlag: photoNotes.get(id)?.celebration, aiPick: id === heroId, postedAt: Date.parse(tsOf.get(id) || "") || 0 }; signals.set(id, s); }
    return s;
  };
  for (const msg of timeline.messages) {
    const r = msg.repliesToMediaId;
    if (r && inTrip(r) && (msg.text || "").trim()) bump(r).replies.push(msg.text);
  }
  for (const [id, n] of photoNotes) if (inTrip(id) && n.celebration && n.celebration !== "none") bump(id);
  if (heroId && inTrip(heroId)) bump(heroId);

  let hero: string | null = null;
  const choice = pickHero(signals);
  if (choice) {
    // The chat says WHEN, the eyes say WHICH. A "thank you everyone" attaches to the last photo
    // posted before it, which at a party is rarely the cake — so when celebration words drove the
    // pick, look back over the run-up for the flagged shot. (Nothing flagged → unchanged.)
    const postedAt = new Map<string, number>();
    for (const msg of timeline.messages) {
      if (!msg.attachesMediaId || !msg.timestamp) continue;
      const at = Date.parse(msg.timestamp);
      if (!Number.isNaN(at)) postedAt.set(msg.attachesMediaId, at);
    }
    const celebrationOf = new Map([...photoNotes].map(([id, n]) => [id, n.celebration]));
    hero = choice.why.includes("celebration words")
      ? pickCelebrationHero(choice.mediaId, postedAt, celebrationOf)
      : choice.mediaId;
    console.error(`hero: ${hero} — ${choice.why} (score ${choice.score.toFixed(1)})`
      + (hero !== choice.mediaId ? ` [moved from ${choice.mediaId} to the flagged shot]` : ""));
  } else if (heroId && inTrip(heroId)) {
    hero = heroId;
    console.error(`hero: AI visual pick → ${hero}`);
  } else if (heroId) {
    console.error(`hero ${heroId} is outside the trip window — ignoring`);
  }
  // Rank the STAND-INS too, best first, and persist them. If the user later removes the climax, the
  // editor promotes the next of these — the AI's second choice — instead of guessing positionally.
  // Same scoring as the hero itself, so the runner-up really is the runner-up.
  const ranked = [...signals.entries()]
    .map(([id, sg]) => [id, scoreHero(sg)] as const)
    .filter(([, sc]) => sc > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id);
  const heroCandidates = [...new Set([
    ...(hero ? [hero] : []),
    ...ranked,
    ...(heroId && inTrip(heroId) ? [heroId] : []),
  ])].slice(0, 6);
  curation = { ...curation, heroCandidates };

  // Bake each shot's people-count (from face analysis) so the length trim can prefer people over
  // scenery — and so a RE-ROLL at a different length can re-trim without re-running face work.
  // media id → file name. Also the only identifier that survives a re-plan: adding photos
  // renumbers every id, so anything remembered ACROSS runs (accepted captions) is keyed by file.
  const fileOf = new Map(timeline.media.map((m) => [m.id, m.file]));
  const peopleN = (mid: string) => (people ? ((people.byFile as Record<string, number[]>)[fileOf.get(mid) || ""] || []).length : 1);
  // Face-aware framing: the normalized face centroid becomes the shot's crop focal point, so a
  // 9:16 cover-crop keeps the people in frame instead of losing an off-centre subject.
  const focusOf = (mid: string): [number, number] | undefined => (people?.focus ? people.focus[fileOf.get(mid) || ""] : undefined);
  // The face span + the photo's size, for the pan-across-a-wide-group move (kenburns sweepFor).
  const dimsOf = new Map(timeline.media.map((m) => [m.id, m.width && m.height ? { imgW: m.width, imgH: m.height } : null]));
  const spanExtra = (mid: string) => {
    const span = (people as { span?: Record<string, [number, number]> } | null)?.span?.[fileOf.get(mid) || ""];
    const d = dimsOf.get(mid);
    return span && d ? { faceSpan: span, ...d } : {};
  };
  // A shot the group LAUGHED at — purely textual (a 😂/🤣/lol reply), so it costs nothing and it's
  // one of the few honest signals for "this was funny".
  const LAUGH = /😂|🤣|😆|😹|\blol\b|\bhaha+\b|חחח+/i;
  const funnyIds = new Set<string>();
  for (const msg of timeline.messages) {
    if (msg.repliesToMediaId && LAUGH.test(msg.text || "")) funnyIds.add(msg.repliesToMediaId);
  }
  if (funnyIds.size) console.error(`funny: ${funnyIds.size} shots the group laughed at`);
  const addedIds = new Set(timeline.media.filter((m) => addedFiles.has(m.file)).map((m) => m.id));
  if (addedIds.size) console.error(`user-added: ${addedIds.size} shots the user uploaded — prioritised`);
  const peopleOf = (mid: string): number[] | undefined =>
    people ? ((people.byFile as Record<string, number[]>)[fileOf.get(mid) || ""] || undefined) : undefined;
  const phashOf = new Map(timeline.media.filter((m) => m.phash).map((m) => [m.id, m.phash!]));
  // NOTE: do NOT markBuildup here. This runs on the FULL curation, and the buildup flag would then
  // ride along as a spine marker into trimCuration — which adds spine shots unconditionally, letting
  // a solo repeat of the hook's face slip past the person-dedup (the "Dany solo twice" bug). The
  // buildup is re-marked on the actual CUT inside trimCuration's return, which is the only place it
  // means anything.
  curation = { ...curation, moments: curation.moments.map((m) => {
    const fc = focusOf(m.mediaId);
    const who = peopleOf(m.mediaId);
    return { ...m, peopleCount: peopleN(m.mediaId),
      ...(fileOf.get(m.mediaId) ? { file: fileOf.get(m.mediaId) } : {}),
      ...(phashOf.has(m.mediaId) ? { phash: phashOf.get(m.mediaId) } : {}),
      ...(who?.length ? { people: who } : {}),
      ...(funnyIds.has(m.mediaId) ? { funny: true } : {}),
      ...(addedIds.has(m.mediaId) ? { userPick: true, mustInclude: true } : {}),
      ...(fc ? { focusX: fc[0], focusY: fc[1] } : {}), ...spanExtra(m.mediaId) };
  }) };

  // EVERY user-added photo IS in the film — that's the contract ("they asked for these").
  // Decorating the AI's moments isn't enough: an added photo the curation didn't name had no
  // moment at all and quietly missed the reel. Force-insert the missing ones as journey shots,
  // placed chronologically (never before the hook, never after the send-off).
  {
    const have = new Set(curation.moments.map((m) => m.mediaId));
    const missing = [...addedIds].filter((id) => !have.has(id));
    if (missing.length) {
      const ts = (mid: string) => tsOf.get(mid) || "";
      const ms = [...curation.moments];
      for (const id of missing.sort((a, b) => (ts(a) < ts(b) ? -1 : 1))) {
        const fc = focusOf(id);
        const who = peopleOf(id);
        const nm: CuratedMoment = {
          mediaId: id, role: "journey", energy: "warm", userPick: true, mustInclude: true,
          peopleCount: peopleN(id), ...(fileOf.get(id) ? { file: fileOf.get(id) } : {}),
          ...(who?.length ? { people: who } : {}),
          ...(phashOf.has(id) ? { phash: phashOf.get(id) } : {}),
          ...(fc ? { focusX: fc[0], focusY: fc[1] } : {}), ...spanExtra(id),
        };
        let at = ms.length;
        for (let i = 1; i < ms.length; i++) {
          if (ms[i].role === "send_off" || (ts(ms[i].mediaId) && ts(ms[i].mediaId) > ts(id))) { at = i; break; }
        }
        ms.splice(at, 0, nm);
      }
      curation = { ...curation, moments: ms };
      console.error(`user-added: force-inserted ${missing.length} shots the AI missed`);
    }
  }

  // RESERVE — the best trip photos the AI didn't name, ranked. A 90s reel needs ~51 shots on a fast
  // track while the brief typically names ~35, so without these a long reel is silently short. Kept
  // OUT of `moments` so short cuts still use only AI picks; drawn on by the length loop (here and in
  // select.ts, so changing length in the editor has material too).
  {
    const used = new Set(curation.moments.map((m) => m.mediaId));
    const reserve = includedMedia(timeline)
      .filter((m) => m.type === "image" && m.timestamp && !used.has(m.id) && inTrip(m.id))
      .sort((a, b) => (replyCounts.get(b.id) ?? 0) - (replyCounts.get(a.id) ?? 0) || peopleN(b.id) - peopleN(a.id))
      .slice(0, 40)
      .map((m) => {
        const fc = focusOf(m.id);
        return { mediaId: m.id, role: "journey" as const, energy: "warm" as const,
          peopleCount: peopleN(m.id), ...(m.phash ? { phash: m.phash } : {}),
          ...(fc ? { focusX: fc[0], focusY: fc[1] } : {}), ...spanExtra(m.id) };
      });
    if (reserve.length) { curation = { ...curation, reserve }; console.error(`reserve: ${reserve.length} spare shots for longer cuts`); }
  }
  if (hero) {
    // FORCE-INCLUDE. Curation can legitimately drop the climax — a birthday cake is often dark,
    // blurry and low-scoring — and until now we detected the hero correctly and then threw it away
    // ("hero mX not in the cut"), leaving the drop on whatever the brief guessed. The reel MUST be
    // able to build to the moment we identified, so inject it (in chronological position) when it's
    // missing rather than silently falling back.
    if (!inCut.has(hero)) {
      const at = tsOf.get(hero) || "";
      const idx = curation.moments.findIndex((m) => (tsOf.get(m.mediaId) || "") > at);
      const injected = { mediaId: hero, role: "peak" as const, energy: "high" as const, isDrop: true, mustInclude: true };
      const moments = [...curation.moments];
      moments.splice(idx < 0 ? moments.length : idx, 0, injected);
      curation = { ...curation, moments };
      console.error(`hero ${hero} was not curated — force-included as the drop`);
    }
    curation = {
      ...curation,
      moments: curation.moments.map((m) => {
        if (m.mediaId === hero) return { ...m, isDrop: true, role: "peak" as const, energy: "high" as const, mustInclude: true };
        if (m.isDrop) return { ...m, isDrop: false, natSound: undefined, ...(m.role === "peak" ? { role: "journey" as const } : {}) };
        return m;
      }),
    };
  }


  // The FULL curation (everything the AI + coverage chose) is persisted as curation.json so a
  // re-roll can re-trim it to ANY length (the AI's picks, no re-analysis). The INITIAL cut trims
  // to the chosen length here — default SHORT ~30s (the shareable sweet spot).
  // Opener title (place + date, over the opening seconds). Baked onto the curation so it persists
  // through re-rolls (select.ts re-composes from the persisted curation.json). --open-title lets the
  // user rename the trip while keeping the auto date.
  const openArg = (arg("open-title") || "").trim();
  let openTitle = buildOpenTitle(brief.trip.destination, brief.trip.window?.start, brief.trip.window?.end);
  if (openArg) openTitle = { title: openArg, subtitle: openTitle?.subtitle };
  if (openTitle) { curation = { ...curation, openTitle }; console.error(`opener: ${openTitle.title}${openTitle.subtitle ? " · " + openTitle.subtitle : ""}`); }
  // A guaranteed closing card, so the reel NEVER ends abruptly. Real content wins (typed line →
  // the group's own send-off caption); this is only used when neither exists. The trip name + date
  // bookends the opener — clean and always available.
  const closingFallback = openTitle ? `${openTitle.title}${openTitle.subtitle ? ` · ${openTitle.subtitle}` : ""}` : undefined;

  let fullCuration = curation;
  const targetSec = Math.max(12, Number(arg("length-sec") || 30));
  curation = trimCuration(fullCuration, shotsForSeconds(targetSec), tsOf);
  console.error(`cut to ${curation.moments.length} shots (~${targetSec}s) from ${fullCuration.moments.length} curated`);

  // Apply the story pass (computed in parallel with the brief, above) to the FULL curation — not
  // just the cut — because the cut is recomputed below once the track's real bar length is known.
  // A shot the model JUDGED keeps only the caption it chose — judged-and-rejected means silence,
  // which is the whole point (a wrong caption is worse than none). A shot it never saw is left
  // exactly as it was, so this can only improve on proximity, never regress.
  if (captionMap) {
    const before = fullCuration.moments.filter((m) => m.caption?.text).length;
    fullCuration = {
      ...fullCuration,
      moments: fullCuration.moments.map((m) => {
        if (m.caption?.role === "send_off") return m;            // the closing line is sacred — never touch it
        const already = keptCaptions[fileOf.get(m.mediaId) ?? ""];
        if (already) return { ...m, caption: { media: m.mediaId, text: already.text, sender: already.sender, role: m.caption?.role } };
        if (!judged.has(m.mediaId)) return m;                    // never shown to the model — untouched
        const hit = captionMap.get(m.mediaId);
        if (!hit) return { ...m, caption: undefined };            // judged, nothing fits → silence
        return { ...m, caption: { media: m.mediaId, text: hit.text, sender: hit.sender, role: m.caption?.role } };
      }),
    };
    const after = fullCuration.moments.filter((m) => m.caption?.text).length;
    curation = trimCuration(fullCuration, shotsForSeconds(targetSec), tsOf);   // re-cut with captions
    console.error(`story pass applied: ${after} captions kept (${before} by proximity)`);
  }

  // ── Edit Grammar (docs/edit-grammar.md) — classify the story arc, then resolve the 4-layer
  // grammar. Computed BEFORE the music fit so the music layer drives BOTH the window placement
  // (cadence-aware) and the compiler's per-section cadence — keeping the two reconciled. ──────
  // Only spend the extra Gemini call on archetype when the grammar will actually drive the cut;
  // while gated, the instant heuristic is enough (the grammar is persisted for inspection only).
  const useGrammarCadence = process.env.GRAMMAR_CADENCE === "1" || process.argv.includes("--grammar-cadence");
  let grammar: EditGrammar | undefined;
  let classification: ArchetypeClassification | undefined;
  try {
    const ts = curation.moments.map((m) => tsOf.get(m.mediaId) || "").filter(Boolean).sort();
    const tripDays = ts.length >= 2 ? Math.max(1, Math.round((Date.parse(ts[ts.length - 1]) - Date.parse(ts[0])) / 86400000)) : 1;
    const capTexts = (brief.captions ?? []).map((c) => c.text || "");
    const blob = [...capTexts, ...(brief.motifs_jokes ?? [])].join(" ").toLowerCase();
    const signals = {
      destination: brief.trip?.destination,
      tripDays,
      peopleCount: people?.people ?? 0,
      mediaCount: timeline.media.filter((m) => m.included).length,
      hasBirthday: /birthday|bday|b-day|🎂|🎉|cake|happy b/.test(blob),
      hasClearPeak: curation.moments.some((m) => m.isDrop),
      captionCount: capTexts.length,
      sampleCaptions: capTexts.slice(0, 8),
      motifs: brief.motifs_jokes,
    };
    classification = useGrammarCadence
      ? await classifyArchetype(signals)
      : await new HeuristicArchetypeClassifier().classify(signals);
    grammar = selectGrammar({
      archetype: classification.archetype, ordering: classification.ordering,
      lengthTier: tierForSeconds(targetSec),
      profile: (arg("music-profile", "edm") as MusicProfile), // phase 4 tags the catalog; default for the current track
      open: classification.open, end: classification.end,
    });
    console.error(`grammar: ${grammar.archetype}/${grammar.ordering} tier=${grammar.lengthTier} profile=${grammar.music.profile} open=${grammar.open} end=${grammar.end} (conf=${classification.confidence})`);
  } catch (e) {
    console.error(`grammar: skipped (${e instanceof Error ? e.message : e})`);
  }

  // Pick the soundtrack: the chosen vibe (--vibe) or, for AI-pick, the track matching the
  // grammar's music profile. Falls back to --musicmap (default beatmap) if the catalog is empty.
  // Destination drives the AI pick ("the music matches where you went") — feed it the trip's
  // destination AND the place names, since a brief may say "Paros" in places but "Greece" up top.
  const tripPlaces = [brief.trip.destination, ...brief.places.map((p) => p.name)].filter(Boolean).join(" ");
  // The reel is the AI's target PLUS the user's own picks, which extend it — so ask for a track long
  // enough for what we're actually about to cut, not just the preset.
  const needSec = Math.max(targetSec, Math.round(curation.moments.length * 2.5)) + 4;
  const track = pickTrack(loadCatalog(), { trackId: arg("track"), vibe: arg("vibe"), profile: grammar?.music.profile, destination: tripPlaces, needSec });
  const beatmapFile = track ? join("assets", "beatmaps", track.beatmap) : musicmapPath;
  if (track) console.error(`track: ${track.id} (${track.vibe}→${track.profile}) ${track.bpm}bpm  [dest: ${tripPlaces.slice(0, 60)}]`);


  let music; let musicStartSec = 0; let plan;
  // Set to the music-fit closure below when there's a beatmap, so the caption pass at the end can
  // rebuild the plan through the same path that produced it.
  let refit: (() => ReturnType<StoryEngine["fitCurationToMusic"]>["plan"]) | null = null;
  if (beatmapFile) {
    const full = loadMusicMap(JSON.parse(readFileSync(beatmapFile, "utf8")));
    // Returns the plan so TS keeps `plan` narrowed across the measure/adjust loop below.
    const fitOnce = () => {
      const fit = engine.fitCurationToMusic(curation, full, { length: "short", ctaUrl, targetSec, closingLine: endLine || undefined, closingFallback });
      music = fit.music; musicStartSec = fit.musicStartSec;
      return fit.plan;
    };
    refit = fitOnce;
    plan = fitOnce();

    // ── HIT THE REQUESTED LENGTH ────────────────────────────────────────────────────────────
    // A shot is one BAR, and a bar is 240/bpm — so the same shot count runs 89s on a 108bpm track
    // but 65s on a 137bpm one (measured). A fixed seconds-per-shot estimate can't serve both, and a
    // shots x barSec formula doesn't either: the compiler adds its own time (closing card, drop
    // hold, phrase snapping) that isn't proportional to tempo.
    // So don't predict — MEASURE. Compile (deterministic, no Gemini, milliseconds), read the real
    // duration, adjust the shot count, recompile. Converges in 1-2 passes on any track.
    // The user's own picks EXTEND the reel — they're additive by design (trimCuration keeps them on
    // top of the AI's budget). So the duration we aim at grows with them, otherwise this loop would
    // trim the AI's selection back down to make room and quietly undo that.
    const userPickCount = fullCuration.moments.filter((m) => m.userPick).length;
    const tolerance = Math.max(3, targetSec * 0.06);
    for (let pass = 0; pass < 4; pass++) {
      const film = compileEditPlan(plan, music!);
      const dur = film.totalFrames / film.fps;
      const perShot = dur / Math.max(1, curation.moments.length);
      // The closing card EXTENDS the reel at 30/60 — at those lengths every image slot matters, so
      // the photos get the full chosen length and the card rides after. At 90 it stays INSIDE:
      // Instagram hard-caps Reels at 90s, and a 94s file can't be posted.
      const cardSec = (film.segments.find((sg) => sg.closingLine)?.durationFrames ?? 0) / film.fps;
      const effTarget = Math.min(targetSec + cardSec, MAX_REEL_SEC);
      const goal = effTarget + userPickCount * perShot;
      if (Math.abs(dur - goal) <= tolerance) {
        if (pass) console.error(`length: ${dur.toFixed(1)}s for ${targetSec}s target (${curation.moments.length} shots, ${pass} pass${pass > 1 ? "es" : ""})`);
        break;
      }
      const want = Math.max(6, Math.round((curation.moments.length - userPickCount) * (effTarget / Math.max(0.1, dur - userPickCount * perShot))));
      if (want === curation.moments.length - userPickCount) break;   // can't move — accept it
      // Not enough curated moments to reach the target? Draw from the reserve.
      if (want > fullCuration.moments.length) {
        const have = new Set(fullCuration.moments.map((m) => m.mediaId));
        const extras = (fullCuration.reserve ?? []).filter((r) => !have.has(r.mediaId)).slice(0, want - fullCuration.moments.length);
        if (!extras.length) { console.error(`length: ${dur.toFixed(1)}s — only ${fullCuration.moments.length} shots available for ${targetSec}s`); break; }
        fullCuration = { ...fullCuration, moments: [...fullCuration.moments, ...extras] };
        console.error(`topped up +${extras.length} from reserve (AI named ${fullCuration.moments.length - extras.length})`);
      }
      curation = trimCuration(fullCuration, Math.min(want, fullCuration.moments.length), tsOf);
      plan = fitOnce();
    }
  } else {
    plan = engine.compose(curation, { length: "short", ctaUrl, closingLine: endLine || undefined, closingFallback });
  }

  // ── THE DEDICATED CAPTION RUN ────────────────────────────────────────────────────────────
  // The chat messages ARE the product — the one thing a CapCut template can never produce — so
  // they get their own Gemini call, judged against the shots the reel ACTUALLY plays.
  //
  // The first pass (parallel with the brief, above) can only guess: it runs before a cut exists,
  // so it judges the 40 most-reacted photos and hopes they overlap the reel. They often don't.
  // Worse, ingest attributes a message to the LAST photo posted before it, and in a group chat
  // people dump fifteen photos and THEN comment — so "קים ג׳ונג ? זה אתה ?" (a man waving from a
  // roof, 14 minutes earlier) was offered against a photo of the villa's wifi password card, and
  // the model rightly rejected it. Correct answer, impossible question.
  //
  // This pass asks the question properly: for every shot in the final cut that is still silent,
  // here is the picture and here are the messages sent around it — which one is about THIS photo?
  if (geminiKey) {
    const silent = curation.moments.filter((m) => !m.caption?.text);
    const shots = withCandidates(
      silent.map((m) => ({ mediaId: m.mediaId, file: fileOf.get(m.mediaId) ?? "", timestamp: tsOf.get(m.mediaId) }))
        .filter((sh) => sh.file),
      timeline,
    );
    if (shots.length) {
      try {
        const late = await matchCaptions(shots, timeline, {
          apiKey: geminiKey,
          model: process.env.GEMINI_MODEL || "gemini-pro-latest",
          fallbackModel: process.env.GEMINI_FALLBACK_MODEL || "gemini-flash-latest",
          thinkingBudget: process.env.GEMINI_THINKING_BUDGET ? Number(process.env.GEMINI_THINKING_BUDGET) : 2048,
          mediaDir: mediaDir!,
        });
        // Never re-use a line the reel already says elsewhere.
        const spoken = new Set(curation.moments.map((m) => m.caption?.text).filter(Boolean));
        let added = 0;
        const apply = (c: typeof curation) => ({ ...c, moments: c.moments.map((m) => {
          const hit = m.caption?.text ? undefined : late.get(m.mediaId);
          if (!hit || spoken.has(hit.text)) return m;
          spoken.add(hit.text); added++;
          return { ...m, caption: { media: m.mediaId, text: hit.text, sender: hit.sender } };
        }) });
        if (late.size) {
          curation = apply(curation);
          fullCuration = apply(fullCuration);   // so the ledger + future re-rolls keep them
          console.error(`caption run on the final cut: +${added} message(s) on ${shots.length} silent shot(s)`);
        }
      } catch (e) {
        console.error(`caption run: skipped (${e instanceof Error ? e.message : e})`);
      }
    }
  }

  // Then hand any remaining shots the chat messages whose own photos were trimmed away.
  {
    const withCaptions = reattachCaptions(curation, fullCuration, tsOf);
    if (withCaptions !== curation) {
      curation = withCaptions;
      plan = refit ? refit() : engine.compose(curation, { length: "short", ctaUrl, closingLine: endLine || undefined, closingFallback });
    }
  }
  if (track) {
    plan.music = `music/${track.file}`;       // _render stages assets/private/music/<file>
    plan.musicCredit = creditFor(track);      // CC-BY needs a credit; Pixabay/CC0 → undefined
  }

  if (grammar) {
    // GATED: per-section cadence is wired but has an unsolved long build-up (see
    // docs/edit-grammar.md §9 / the reconciliation todo). Until that's fixed, production uses
    // the cleaner uniform-bar cadence — embed the grammar only when GRAMMAR_CADENCE=1 (or
    // --grammar-cadence). grammar.json is always persisted for inspection. The climax-on-drop
    // behaviour applies either way.
    if (useGrammarCadence) plan.musicGrammar = grammar.music;
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "grammar.json"), JSON.stringify({ ...grammar, classification, applied: useGrammarCadence }, null, 2));
    console.error(`grammar cadence ${useGrammarCadence ? "APPLIED" : "gated (uniform cadence live)"}`);
  }

  // mediamap: every timeline media id → its renderer path (publicDir-relative).
  const mediamap: Record<string, string> = {};
  for (const m of timeline.media) mediamap[m.id] = `${publicPrefix}/${m.file}`;

  // SAME GATE AS select.ts: the plan may not name media the map doesn't have. On this path the
  // mediamap is built from the very timeline the plan was cut from, so a mismatch means a real
  // bug (a stale pin, a remap that missed) — catch it here, not in the renderer.
  plan = pruneToMediaMap(plan, mediamap);
  validateEditPlan(plan, mediamap);

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "editplan.json"), JSON.stringify(plan, null, 2));
  writeFileSync(join(outDir, "mediamap.json"), JSON.stringify(mediamap, null, 2));
  // Persist the FULL curation (so a re-roll can re-trim to any length with no LLM/face re-run)
  // + the selection grid reflecting the ACTUAL cut's included shots.
  writeFileSync(join(outDir, "curation.json"), JSON.stringify(fullCuration, null, 2));
  writeFileSync(join(outDir, "timeline.json"), JSON.stringify(timeline, null, 2));
  // Accepted captions accumulate: a line that has been in the reel is never re-judged again.
  for (const mo of fullCuration.moments) {
    const f = fileOf.get(mo.mediaId), t = mo.caption?.text;
    if (f && t && mo.caption?.role !== "send_off") keptCaptions[f] = { text: t, sender: mo.caption?.sender };
  }
  writeFileSync(join(outDir, CAPTIONS_FILE), JSON.stringify(keptCaptions, null, 2));
  writeFileSync(join(outDir, "grid.json"), JSON.stringify(buildSelectionGrid(timeline, curation, plan.moments.map((m) => m.mediaId)), null, 2));

  // Thumbnails for the Advanced grid (every media item, so the user can add any shot back),
  // plus ~1280px preview variants for the live in-browser player (images only — a phone can't
  // composite 12MP camera JPEGs at 30fps; the mp4 render keeps the originals).
  try {
    const { makeThumbnails } = await import("../ingest/thumbs");
    const items = timeline.media.map((m) => ({ id: m.id, file: m.file }));
    const thumbs = await makeThumbnails(mediaDir!, join(outDir, "thumbs"), items, 8);
    const previews = await makeThumbnails(
      mediaDir!, join(outDir, "previews"),
      items.filter((it) => !/\.(mp4|mov|m4v|3gp|avi|webm|mkv)$/i.test(it.file)), 8, 1280);
    console.error(`thumbnails: ${thumbs.length}/${timeline.media.length}, previews: ${previews.length}`);
  } catch (e) {
    console.error(`thumbnails skipped: ${e instanceof Error ? e.message : e}`);
  }
  if (music) writeFileSync(join(outDir, "musicmap.json"), JSON.stringify(music, null, 2));
  // The COMPILED film, for the browser's live @remotion/player preview (see select.ts).
  if (music) writeFileSync(join(outDir, "film.json"), JSON.stringify(compileEditPlan(plan, music), null, 2));
  // Render hints: the music in-point (highlight start) for the renderer's Audio startFrom.
  writeFileSync(join(outDir, "render-meta.json"), JSON.stringify({ musicStartSec, planVersion: Date.now() }, null, 2));

  const included = timeline.media.filter((m) => m.included).length;
  console.error(
    `plan: ${timeline.media.length} media (${included} kept), ${plan.moments.length} moments, ` +
    `template=${plan.title}, drop=${plan.moments.find((m) => m.transition === "boom")?.mediaId ?? "none"}`,
  );
}
main().catch((e) => { console.error(e); process.exit(1); });
