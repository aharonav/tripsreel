import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { StoryEngine } from "./engine";
import { loadStoryBrief } from "./brief";
import { compileEditPlan } from "../editplan/compile";

// Golden test on the REAL validated trip (Paros 2026). The Story Intelligence phase
// produced this brief from the actual chat; the Story Engine must turn it into a faithful
// EditPlan and that plan must compile against a beat grid. This is the §3 contract:
// StoryBrief → EditPlan → render.
const brief = loadStoryBrief(
  JSON.parse(
    readFileSync(
      resolve(process.cwd(), "docs/superpowers/poc-samples/story-brief-paros.json"),
      "utf8",
    ),
  ),
);

// Synthetic 123-BPM beat grid (the brief's atmosphere_match.bpm) — plenty long.
const beatInterval = 60 / 123;
const beats = Array.from({ length: 400 }, (_, i) => +(i * beatInterval).toFixed(4));

describe("StoryEngine on the Paros brief", () => {
  const engine = new StoryEngine();

  it("uses a swappable provider, hidden behind the engine", () => {
    expect(engine.providerName).toBe("rules");
  });

  it("produces a validated EditPlan", async () => {
    const plan = await engine.plan(brief, { length: "short", ctaUrl: "https://tripreel.app/paros" });
    expect(plan.moments.length).toBeGreaterThan(10);
    expect(plan.title).toBe("Paros 2026");
  });

  it("opens on a real moment (a hook), never a title card", async () => {
    const plan = await engine.plan(brief);
    expect(plan.openTitle).toBeUndefined();
    expect(plan.moments[0].role).toBe("hook");
  });

  it("picks the cinematic template from the driving/energetic vibe", async () => {
    const curation = await engine.curate(brief);
    expect(curation.template).toBe("cinematic");
  });

  it("lands the birthday on the drop as a single boom", async () => {
    const plan = await engine.plan(brief);
    const booms = plan.moments.filter((m) => m.transition === "boom");
    expect(booms).toHaveLength(1);
    // The birthday event media (place_on: "drop") in the brief is m179/m180.
    expect(["m179", "m180"]).toContain(booms[0].mediaId);
    expect(booms[0].role).toBe("peak");
  });

  it("builds up into the drop", async () => {
    const plan = await engine.plan(brief);
    expect(plan.moments.some((m) => m.buildup)).toBe(true);
  });

  it("honors EVERY data-driven must-include", async () => {
    const plan = await engine.plan(brief, { length: "short" });
    const ids = new Set(plan.moments.map((m) => m.mediaId));
    for (const cf of brief.crowd_favorites.filter((c) => c.must_include)) {
      expect(ids.has(cf.media)).toBe(true);
    }
  });

  it("closes on the loved send-off shot, its line lifted to the closing card", async () => {
    const plan = await engine.plan(brief);
    const sendOff = plan.moments.find((m) => m.role === "send_off");
    expect(sendOff?.mediaId).toBe("m251");                 // still ends on that exact photo
    expect(plan.closingLine).toBe("היה מושלם");            // the line is now the closing card
    expect(sendOff?.caption).toBeUndefined();              // …and not duplicated on the shot
  });

  it("keeps captions sparse — a few WhatsApp lines, not one per shot", async () => {
    const plan = await engine.plan(brief);
    const caps = plan.moments.map((m) => m.caption).filter(Boolean);
    expect(caps.length).toBeGreaterThan(0);
    expect(caps.length).toBeLessThanOrEqual(Math.ceil(plan.moments.length / 2));
  });

  it("puts the viral CTA on the closing card", async () => {
    const plan = await engine.plan(brief, { ctaUrl: "https://tripreel.app/paros" });
    expect(plan.endTitle?.url).toBe("https://tripreel.app/paros");
  });

  it("keeps the short cut tighter than the long cut", async () => {
    const short = await engine.plan(brief, { length: "short" });
    const long = await engine.plan(brief, { length: "long" });
    expect(long.moments.length).toBeGreaterThanOrEqual(short.moments.length);
  });

  it("compiles to a beat-locked film with exactly one drop hit", async () => {
    const plan = await engine.plan(brief);
    const film = compileEditPlan(plan, beats);
    expect(film.totalFrames).toBeGreaterThan(0);
    expect(film.segments.filter((s) => s.boom)).toHaveLength(1);
    // every cut lands on a real beat (or is an explicit-duration build-up clip)
    expect(film.segments.length).toBeGreaterThan(plan.moments.length - 1);
  });

  it("planFitToMusic fits the cut to a full track (chorus in-point, drop on the climax)", async () => {
    // A 120s track with a loud part + drop at 80s.
    const tBeats = Array.from({ length: 240 }, (_, i) => +(i * 0.5).toFixed(3));
    const energyCurve = Array.from({ length: 240 }, (_, i) => (i >= 150 && i < 180 ? 1 : 0.3));
    const full = {
      durationSec: 120, beats: tBeats,
      downbeats: Array.from({ length: 60 }, (_, i) => i * 2),
      phraseBoundaries: Array.from({ length: 30 }, (_, i) => i * 4),
      dropSec: 80, buildStartSec: 76, energyCurve, energyHopSec: 0.5,
    };
    const fit = await engine.planFitToMusic(brief, full);
    expect(fit.musicStartSec).toBeGreaterThan(0);       // starts in the song, not the intro
    expect(fit.music.dropSec).toBeDefined();            // the drop is inside the window
    const film = compileEditPlan(fit.plan, fit.music);
    const boom = film.segments.find((s) => s.boom)!;
    // the climax lands on the music drop (within a beat)
    expect(Math.abs(boom.startFrame - Math.round(fit.music.dropSec! * film.fps))).toBeLessThan(30);
  });

  it("treats the birthday clip as video and features its nat-sound on the drop", async () => {
    const plan = await engine.plan(brief);
    const drop = plan.moments.find((m) => m.transition === "boom")!;
    expect(drop.mediaId).toBe("m179");        // the catalog marks m179 as video
    expect(drop.mediaType).toBe("video");
    expect(drop.kenBurns).toBe("still");       // video holds steady, no Ken Burns
    expect(drop.mute).toBe(false);             // its own audio is featured
    expect(drop.natSound?.duckMusicTo).toBe(0.2);
  });

  it("carries the nat-sound + media type through compile to the boom segment", async () => {
    const plan = await engine.plan(brief);
    const film = compileEditPlan(plan, beats);
    const boom = film.segments.find((s) => s.boom)!;
    expect(boom.mediaType).toBe("video");
    expect(boom.natSound?.duckMusicTo).toBe(0.2);
    expect(boom.mute).toBe(false);
  });
});
