import { describe, it, expect } from "vitest";
import { StoryEngine } from "./engine";
import { compileEditPlan } from "../editplan/compile";
import { Curation } from "./provider";
import { MusicMap, loadMusicMap, dropCandidates } from "../editplan/beatmap";

// 120 BPM grid, 240s track with TWO drops: a weak one at 16s (short ramp) and the real one at
// 56s (long ramp). The energy curve rises 4s into the first drop and 24s into the second.
const beats = Array.from({ length: 480 }, (_, i) => +(i * 0.5).toFixed(3));
const downbeats = Array.from({ length: 120 }, (_, i) => i * 2);
const energyCurve = Array.from({ length: 240 }, (_, i) => {
  if (i >= 12 && i < 16) return 0.3 + (i - 12) * 0.1;   // short ramp into drop #1
  if (i >= 16 && i < 26) return 0.8;                     // drop #1 body
  if (i >= 32 && i < 56) return 0.2 + (i - 32) * 0.03;   // LONG ramp into drop #2
  if (i >= 56 && i < 80) return 1.0;                     // drop #2 body
  return 0.2;
});
const raw: MusicMap = {
  durationSec: 240, beats, downbeats,
  dropSec: 16,
  sections: [
    { startSec: 0, endSec: 16, label: "build" },
    { startSec: 16, endSec: 26, label: "drop" },
    { startSec: 26, endSec: 56, label: "build" },
    { startSec: 56, endSec: 80, label: "drop" },
    { startSec: 80, endSec: 240, label: "outro" },
  ],
  energyCurve, energyHopSec: 1,
};

function cur(preJourneys: number): Curation {
  const js = Array.from({ length: preJourneys }, (_, i) => (
    { mediaId: `j${i}`, role: "journey", energy: "high" } as Curation["moments"][number]));
  return {
    title: "t", template: "cinematic", music: "m.mp3",
    moments: [
      { mediaId: "h", role: "hook", energy: "high" },
      ...js,
      { mediaId: "b", role: "journey", energy: "high", isBuildup: true },
      { mediaId: "d", role: "peak", energy: "calm", isDrop: true },
      { mediaId: "s", role: "send_off", energy: "warm" },
    ],
  };
}

const FPS = 30;
const barSec = 2;

describe("drop anchor — the anchor wins, the order bends", () => {
  it("loadMusicMap anchors on the drop with the longest build-up", () => {
    const m = loadMusicMap(raw);
    expect(m.dropSec).toBe(56);           // not the annotated 16 — ramp 24s beats ramp 4s
    expect(dropCandidates(raw).length).toBeGreaterThanOrEqual(2);   // sections + energy onsets
  });

  it("feasible build: the window shifts so the boom lands dead on the chosen drop", () => {
    const m = loadMusicMap(raw);
    // hook + 8 journeys + buildup = 10 bars of build; drop must arrive at 20s into the window.
    const fit = new StoryEngine().fitCurationToMusic(cur(8), m, {});
    const film = compileEditPlan(fit.plan, fit.music);
    const boom = film.segments.find((s) => s.boom)!;
    expect(boom.mediaId).toBe("d");
    // window starts at 56 - 20 = 36s; the windowed drop is at 20s → boom at bar 10.
    expect(fit.musicStartSec).toBe(36);
    expect(Math.abs(boom.startFrame / FPS - 10 * barSec)).toBeLessThan(0.05);
    expect(Math.abs(boom.startFrame / FPS - (fit.music.dropSec ?? -1))).toBeLessThan(0.05);
  });

  it("infeasible build: the highlight moves to the reachable bar, overflow plays after it, nothing is lost", () => {
    const m = loadMusicMap(raw);
    // 40 pre-drop bars needed, but the deepest drop (56s) supports only 28 — the highlight must
    // move to bar 28; the 12 overflow photos play right after the boom.
    const c = cur(38);
    const fit = new StoryEngine().fitCurationToMusic(c, m, {});
    const film = compileEditPlan(fit.plan, fit.music);
    const boom = film.segments.find((s) => s.boom)!;
    expect(boom.mediaId).toBe("d");
    // boom on the (windowed) drop instant, at 28 bars = 56s with the window at 0.
    expect(fit.musicStartSec).toBe(0);
    expect(Math.abs(boom.startFrame / FPS - 28 * barSec)).toBeLessThan(0.05);
    expect(Math.abs(boom.startFrame / FPS - (fit.music.dropSec ?? -1))).toBeLessThan(0.05);
    // every moment survives the reorder — overflow is repositioned, never dropped.
    const before = new Set(c.moments.map((x) => x.mediaId));
    const after = new Set(fit.plan.moments.map((x) => x.mediaId));
    expect(after).toEqual(before);
    // the buildup still sits immediately before the drop.
    const ids = fit.plan.moments.map((x) => x.mediaId);
    expect(ids[ids.indexOf("d") - 1]).toBe("b");
  });
});

describe("energy-derived candidates — a late chorus rescues a late highlight", () => {
  // The analyzer labels ONLY the early drop (16s); the big chorus at ~56s is unlabeled but
  // plainly visible in the energy curve. A 20-bar build must anchor there, NOT yank the
  // highlight to the start of the reel.
  const earlyOnly: MusicMap = {
    ...raw,
    dropSec: 16,
    sections: [
      { startSec: 0, endSec: 16, label: "build" },
      { startSec: 16, endSec: 26, label: "drop" },
      { startSec: 26, endSec: 240, label: "verse" },
    ],
  };
  it("keeps the highlight at its chronological bar, boom dead on the energy chorus", () => {
    const m = loadMusicMap(earlyOnly);
    const c = cur(18);   // hook + 18 journeys + buildup = 20 bars of build
    const fit = new StoryEngine().fitCurationToMusic(c, m, {});
    const film = compileEditPlan(fit.plan, fit.music);
    const boom = film.segments.find((s) => s.boom)!;
    expect(boom.mediaId).toBe("d");
    // no reorder: the drop arrives at exactly 20 bars, deep in the reel — not at the start.
    expect(Math.abs(boom.startFrame / FPS - 20 * barSec)).toBeLessThan(0.05);
    expect(Math.abs(boom.startFrame / FPS - (fit.music.dropSec ?? -1))).toBeLessThan(0.05);
    const ids = fit.plan.moments.map((x) => x.mediaId);
    expect(ids.indexOf("d")).toBe(ids.length - 2);   // still right before the send-off
  });
});

describe("the opener is never squeezed", () => {
  // A track whose ONLY usable hit is in the first bar: exact drop placement would have to cram a
  // 20-bar build into <1 bar, and the compiler paid for it by flashing the first shots past. The
  // engine must abandon exact placement instead.
  const earlyHit: MusicMap = {
    durationSec: 240, beats, downbeats,
    dropSec: 0,
    sections: [{ startSec: 0, endSec: 2, label: "drop" }, { startSec: 2, endSec: 240, label: "verse" }],
    energyCurve: Array.from({ length: 240 }, (_, i) => (i < 2 ? 1 : 0.2)),
    energyHopSec: 1,
  };
  it("gives every pre-drop shot a full bar (no flash-by opener)", () => {
    const m = loadMusicMap(earlyHit);
    const fit = new StoryEngine().fitCurationToMusic(cur(18), m, {});
    const film = compileEditPlan(fit.plan, fit.music);
    const boomIdx = film.segments.findIndex((s) => s.boom);
    const barFrames = barSec * FPS;
    for (const s of film.segments.slice(0, Math.max(1, boomIdx))) {
      expect(s.durationFrames).toBeGreaterThanOrEqual(barFrames - 2);
    }
    expect(film.segments[0].durationFrames).toBeGreaterThanOrEqual(barFrames - 2);
  });
});

// A house remix that is loud nearly all the way through: ONE analyzer-labelled drop at 56s, and an
// energy curve that wobbles around the "high" line so onsets fire every few seconds — the later ones
// with longer (noise) "ramps". The real reel: the boom landed on a noise onset 12s past the drop you
// can hear, so the starred highlight missed it.
describe("drop anchor — a flat, loud track", () => {
  const wobble = Array.from({ length: 240 }, (_, i) => (i < 20 ? 0.2 : i % 6 === 0 ? 0.26 : 0.34 + (i % 6) * 0.004));
  const flat: MusicMap = {
    durationSec: 240, beats, downbeats, dropSec: 56,
    sections: [
      { startSec: 0, endSec: 56, label: "verse" },
      { startSec: 56, endSec: 220, label: "drop" },
      { startSec: 220, endSec: 240, label: "outro" },
    ],
    energyCurve: wobble, energyHopSec: 1,
  };

  it("has noise onsets to tempt it", () => {
    expect(dropCandidates(flat).filter((c) => !c.labeled).length).toBeGreaterThan(5);
  });

  it("anchors on the labelled drop, not a louder-looking onset", () => {
    expect(loadMusicMap(flat).dropSec).toBe(56);
    const fit = new StoryEngine().fitCurationToMusic(cur(8), loadMusicMap(flat), {});
    const film = compileEditPlan(fit.plan, fit.music);
    const boom = film.segments.find((s) => s.boom)!;
    expect(boom.mediaId).toBe("d");
    // The boom sits on the track's real drop: window start + boom time = 56s in the song.
    expect(Math.abs(fit.musicStartSec + boom.startFrame / FPS - 56)).toBeLessThan(0.05);
  });

  it("still falls back to an onset when the labelled drop is too early for the build", () => {
    const early: MusicMap = { ...flat, dropSec: 4, sections: [{ startSec: 4, endSec: 220, label: "drop" }] };
    const fit = new StoryEngine().fitCurationToMusic(cur(8), loadMusicMap(early), {});
    const film = compileEditPlan(fit.plan, fit.music);
    const boom = film.segments.find((s) => s.boom)!;
    expect(boom.mediaId).toBe("d");                     // the highlight keeps the boom
    expect(fit.musicStartSec + boom.startFrame / FPS).toBeGreaterThan(4 + 10);   // deeper than the too-early drop
  });
});
