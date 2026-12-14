import { describe, it, expect } from "vitest";
import { compileEditPlan } from "./compile";
import { loadMusicMap, nextAtOrAfter, isMusicMap, MusicMap } from "./beatmap";
import { EditPlan } from "./types";

// 120 BPM grid: beat every 0.5s, bar (downbeat) every 2s, phrase every 4s (8 beats).
const beats = Array.from({ length: 240 }, (_, i) => +(i * 0.5).toFixed(3));
const downbeats = Array.from({ length: 60 }, (_, i) => i * 2);
const phraseBoundaries = Array.from({ length: 30 }, (_, i) => i * 4);
const music: MusicMap = { durationSec: 120, beats, downbeats, phraseBoundaries };

function plan(moments: EditPlan["moments"]): EditPlan {
  return { title: "t", fps: 30, width: 1080, height: 1920, music: "m.mp3", moments };
}
const warm = { mediaId: "m1", role: "journey", energy: "warm", kenBurns: "zoom_in", transition: "fade" } as const;
const rapid = { mediaId: "m1", role: "journey", energy: "rapid", kenBurns: "zoom_in", transition: "hard_cut" } as const;

describe("MusicMap helpers", () => {
  it("nextAtOrAfter returns the first grid point at/after t", () => {
    expect(nextAtOrAfter(phraseBoundaries, 2.0)).toBe(4);
    expect(nextAtOrAfter(phraseBoundaries, 4.0)).toBe(4);
    expect(nextAtOrAfter(phraseBoundaries, 0)).toBe(0);
  });
  it("loadMusicMap validates ascending beats; isMusicMap discriminates", () => {
    expect(loadMusicMap(music).phraseBoundaries).toHaveLength(30);
    expect(isMusicMap(music)).toBe(true);
    expect(isMusicMap(beats)).toBe(false);
    expect(() => loadMusicMap({ beats: [1, 1] })).toThrow(/ascending/i);
  });
});

describe("phrase-aware cutting (the ditty stays intact)", () => {
  it("a bare beat list cuts on the raw beat (no phrasing)", () => {
    const f = compileEditPlan(plan([warm]), beats);
    expect(f.segments[0].durationFrames).toBe(30); // warm = 2 beats = 1.0s
  });

  it("a MusicMap stretches a HERO cut to the next phrase boundary", () => {
    const f = compileEditPlan(plan([warm]), music);
    expect(f.segments[0].durationFrames).toBe(120); // 2.0s → snapped out to the 4.0s phrase
  });

  it("cuts montage shots on the bar (one bar each, 1-2-3-4 → switch)", () => {
    // With downbeats present, every montage shot holds exactly one bar (2s = 60f at 120 BPM),
    // cut on the downbeat — a steady, locked-to-the-music cadence.
    const f = compileEditPlan(plan([rapid, rapid, rapid]), music);
    expect(f.segments[0].durationFrames).toBe(60);
    expect(f.segments[1].durationFrames).toBe(60);
  });

  it("grammar-driven cadence varies by musical section (and stays on-beat)", () => {
    const mm: MusicMap = { durationSec: 120, beats, downbeats, phraseBoundaries, dropSec: 40, buildStartSec: 36 };
    const grammar = {
      profile: "edm" as const,
      cadenceBySection: {
        intro: "phrase_hold", verse: "downbeat", build: "half_bar",
        drop: "on_beat_burst", chorus: "on_beat_burst", outro: "phrase_hold",
      } as const,
      climaxPattern: "ramp_hit" as const, outro: "boundary_lock" as const, anticipationFrames: 2,
    };
    // 8 montage shots, no boom (so the climax stretch doesn't fire) — pure cadence test.
    const f = compileEditPlan({ ...plan(Array.from({ length: 8 }, () => rapid)), musicGrammar: grammar }, mm);
    expect(f.segments[0].durationFrames).toBe(120);                 // intro → phrase_hold (4s phrase)
    const verse = f.segments.find((s) => s.startFrame >= Math.round(12 * 30) && !s.title)!;
    expect(verse.durationFrames).toBe(60);                          // verse → downbeat (1 bar = 2s)
    const beatFrames = new Set(beats.map((b) => Math.round(b * 30)));
    for (const s of f.segments) { if (!s.title) expect(beatFrames.has(s.startFrame)).toBe(true); }
  });

  it("HARD INVARIANT: every cut lands on the beat grid (incl. explicit-duration ramp cuts)", () => {
    const beatFrames = new Set(beats.map((b) => Math.round(b * 30)));
    // mix the cadence paths + an off-grid explicit duration that MUST be quantized to a beat
    const f = compileEditPlan(plan([warm, { ...rapid, durFrames: 17 }, rapid, warm, rapid]), music);
    for (const s of f.segments) {
      if (s.title) continue; // title cards aren't beat-locked
      expect(beatFrames.has(s.startFrame)).toBe(true);
      expect(beatFrames.has(s.startFrame + s.durationFrames)).toBe(true);
    }
  });
});

describe("musical out-point (don't end mid-phrase)", () => {
  it("holds the last shot so the film ends on a phrase boundary", () => {
    const f = compileEditPlan(plan([rapid]), music);
    expect(f.totalFrames).toBe(120); // 0.5s rapid → held to the 4.0s phrase
  });

  it("falls back to downbeats when there are no phrase boundaries", () => {
    const noPhrases: MusicMap = { durationSec: 120, beats, downbeats };
    const f = compileEditPlan(plan([rapid]), noPhrases);
    expect(f.totalFrames).toBe(60); // 0.5s → next downbeat at 2.0s
  });

  it("sets a music resolve-fade", () => {
    const f = compileEditPlan(plan([warm]), music);
    expect(f.musicFadeFrames).toBe(45); // 1.5s @ 30fps
  });

  it("bare-beats path is unchanged (no out-point extension)", () => {
    const f = compileEditPlan(plan([rapid]), beats);
    expect(f.totalFrames).toBe(15);
  });
});
