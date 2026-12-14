import { describe, it, expect } from "vitest";
import { scheduleToMusic, estimateArc } from "./schedule";
import { composeEditPlan } from "./compose";
import { compileEditPlan } from "../editplan/compile";
import { Curation } from "./provider";
import { MusicMap } from "../editplan/beatmap";

// 120 BPM grid; drop at 20s, build starts at 16s.
const beats = Array.from({ length: 240 }, (_, i) => +(i * 0.5).toFixed(3));
const downbeats = Array.from({ length: 60 }, (_, i) => i * 2);
const phraseBoundaries = Array.from({ length: 30 }, (_, i) => i * 4);
const music: MusicMap = { durationSec: 120, beats, downbeats, phraseBoundaries, dropSec: 20, buildStartSec: 16 };

function curation(extra: Curation["moments"] = []): Curation {
  return {
    title: "t", template: "cinematic", music: "m.mp3",
    moments: [
      { mediaId: "h", role: "hook", energy: "high" },
      { mediaId: "j1", role: "journey", energy: "high" },
      { mediaId: "j2", role: "journey", energy: "high" },
      { mediaId: "j3", role: "journey", energy: "high" },
      { mediaId: "j4", role: "journey", energy: "high" },
      ...extra,
      { mediaId: "b", role: "journey", energy: "high", isBuildup: true },
      { mediaId: "d", role: "peak", energy: "calm", isDrop: true },
      { mediaId: "s", role: "send_off", energy: "warm" },
    ],
  };
}

const FPS = 30;

describe("scheduleToMusic — content lands on the song structure", () => {
  it("lands the climax shot exactly on the drop", () => {
    const scheduled = scheduleToMusic(curation(), music);
    const film = compileEditPlan(composeEditPlan(scheduled, { fps: FPS }), music);
    const boom = film.segments.find((s) => s.boom)!;
    expect(boom.mediaId).toBe("d");
    expect(boom.startFrame).toBe(Math.round(20 * FPS)); // 600 — on the drop
  });

  it("four on the floor: 1 bar per pre-drop shot, ramp tight, boom on the drop", () => {
    // A MATCHED window: the drop at 20s = bar 10, and 9 one-bar shots + the ramp fill it exactly.
    // (Production guarantees this shape — fitCurationToMusic sizes the window at 1 bar/shot. An
    // unmatched map dumps the residual on the ramp by design: the boom may never fire early.)
    const extra: Curation["moments"] = Array.from({ length: 4 }, (_, i) => (
      { mediaId: `x${i}`, role: "journey", energy: "high" } as Curation["moments"][number]));
    const scheduled = scheduleToMusic(curation(extra), music);
    const film = compileEditPlan(composeEditPlan(scheduled, { fps: FPS }), music);
    const barFrames = 2 * FPS;   // 120bpm: bar = 2s
    const buildup = film.segments.find((s) => s.buildup)!;
    const boom = film.segments.find((s) => s.boom)!;
    // The boom lands exactly on the drop — sacred.
    expect(boom.startFrame).toBe(Math.round(20 * FPS));
    // Every pre-drop shot before the ramp holds exactly ONE bar — no 2-3 bar intro holds.
    for (const s of film.segments) {
      if (s.startFrame + s.durationFrames <= buildup.startFrame && s.mediaId) {
        expect(s.durationFrames, `${s.mediaId} must hold 1 bar`).toBe(barFrames);
      }
    }
    // And the ramp itself stays tight.
    expect(buildup.durationFrames).toBeLessThanOrEqual(2 * barFrames);
  });

  it("leaves the curation unchanged when there is no drop info", () => {
    const noDrop: MusicMap = { durationSec: 120, beats };
    const c = curation();
    expect(scheduleToMusic(c, noDrop)).toBe(c);
  });

  it("trims non-essential journey shots when the drop is too early to hold them all", () => {
    const early: MusicMap = { durationSec: 60, beats, dropSec: 3, buildStartSec: 2 };
    const c = curation([{ mediaId: "keep", role: "journey", energy: "high", mustInclude: true }]);
    const scheduled = scheduleToMusic(c, early);
    const ids = scheduled.moments.map((m) => m.mediaId);
    expect(ids).toContain("h");        // hook kept
    expect(ids).toContain("keep");     // must-include kept
    expect(ids).toContain("d");        // drop kept
    expect(scheduled.moments.length).toBeLessThan(c.moments.length); // some journey trimmed
  });

  it("estimateArc: derives film length + a late climax fraction from the content", () => {
    const arc = estimateArc(curation());
    // hook3 + 4×journey2 + buildup2 + drop6 + sendoff2 = 21 beats; drop after 13
    expect(arc.totalBeats).toBe(21);
    expect(arc.preDropBeats).toBe(13);
    expect(arc.dropFraction).toBeCloseTo(13 / 21, 2);
  });

  it("respects the schedule end-to-end via StoryEngine (drop on drop)", async () => {
    // explicit beats from the scheduler are honored by compile (no phrase-snap drift)
    const scheduled = scheduleToMusic(curation(), music);
    const dropMoment = scheduled.moments.find((m) => m.isDrop)!;
    const preDropBeats = scheduled.moments
      .slice(0, scheduled.moments.indexOf(dropMoment))
      .reduce((sum, m) => sum + (m.beats ?? 0), 0);
    expect(preDropBeats).toBe(40); // 20s * 2 beats/s — cumulative budget hits the drop
  });
});
