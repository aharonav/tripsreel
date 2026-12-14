import { describe, it, expect } from "vitest";
import { directorCut, barGrid } from "./director";
import { Curation, CuratedMoment } from "./provider";
import { MusicMap } from "../editplan/beatmap";
import { composeEditPlan } from "./compose";
import { compileEditPlan } from "../editplan/compile";
import { windowMusicMap } from "../editplan/highlight";

// A steady 120 bpm track: a beat every 0.5s, a bar every 2s, phrases every 8 bars (16s), one
// labelled drop at 40s (bar 20), 120s long.
function track(over: Partial<MusicMap> = {}): MusicMap {
  const beats = Array.from({ length: 240 }, (_, i) => i * 0.5);
  const downbeats = beats.filter((_, i) => i % 4 === 0);
  return {
    durationSec: 120, beats, downbeats,
    phraseBoundaries: downbeats.filter((_, i) => i % 8 === 0),
    sections: [{ startSec: 0, endSec: 40, label: "build" as never }, { startSec: 40, endSec: 80, label: "drop" as never }],
    dropSec: 40,
    ...over,
  };
}
const shot = (id: string, extra: Partial<CuratedMoment> = {}): CuratedMoment => ({ mediaId: id, role: "journey", energy: "warm", ...extra });
const cur = (moments: CuratedMoment[]): Curation => ({ title: "t", template: "fun" as never, music: "music/x.mp3", moments } as unknown as Curation);
const ids = (n: number) => Array.from({ length: n }, (_, i) => `m${i}`);

describe("directorCut — the order is law", () => {
  it("keeps every shot in the given order, holds the last one as the ending, full-frame", () => {
    const c = cur([shot("group", { role: "send_off" }), shot("a"), shot("b", { role: "hook" }), shot("c", { isDrop: true })]);
    const f = directorCut(c, track());
    expect(f.curation.moments.map((m) => m.mediaId)).toEqual(["group", "a", "b", "c"]);
    expect(f.curation.moments[0].role).toBe("journey");          // the planner's send_off is gone
    expect(f.curation.moments[3].role).toBe("send_off");         // the LAST shot ends the reel
    expect(f.curation.moments[3].fit).toBe("cover");
    expect(f.curation.moments.some((m) => m.isDrop)).toBe(false); // no star → no drop re-pick
    expect(f.curation.moments.map((m) => m.holdBars)).toEqual([1, 1, 1, 2]);
    expect(f.music.dropSec).toBeUndefined();
  });

  it("slides the song so the first star sits exactly on the labelled drop", () => {
    const ms = ids(12).map((id) => shot(id));
    ms[7].isHighlight = true;                       // 7 one-bar shots before it → bar 7
    const f = directorCut(cur(ms), track());
    expect(f.startSec).toBe(40 - 7 * 2);            // drop at 40s, 7 bars of 2s before the star
    expect(f.landed[0]).toMatchObject({ mediaId: "m7", atSec: 14, accent: "drop", extraBars: 0 });
    expect(f.curation.moments[7].isDrop).toBe(true);
    expect(f.curation.moments[6].isBuildup).toBe(true);
    expect(f.music.dropSec).toBe(40);
    expect(f.curation.moments[7].holdBars).toBe(2);
  });

  it("lands a second star on the next accent by holding a shot between the stars", () => {
    const ms = ids(16).map((id) => shot(id));
    ms[4].isHighlight = true;    // bar 4 → song starts at 40-8 = 32s (bar 16 of the track)
    ms[10].isHighlight = true;   // natural bar: 4 + 2 (star holds 2) + 5 = 11 → track bar 27; half-phrase at 28 → +1 bar
    const f = directorCut(cur(ms), track());
    expect(f.landed[0].accent).toBe("drop");
    expect(f.landed[1]).toMatchObject({ mediaId: "m10", accent: "half", extraBars: 1 });
    expect(f.landed[1].atSec).toBe(56 - 32);     // track bar 28 = 56s, in film time
    // One of the five shots between the stars holds two bars; the stars still hold two each.
    const held = f.curation.moments.slice(5, 10).map((m) => m.holdBars);
    expect(held.filter((b) => b === 2)).toHaveLength(1);
    expect(f.curation.moments[10].holdBars).toBe(2);
    // The second star fires like the drop but is not THE drop.
    expect(f.curation.moments[10].isDrop).toBeFalsy();
  });

  it("gives up on a star whose nearest accent is past the stretch cap — it stays on its own bar", () => {
    const ms = ids(16).map((id) => shot(id));
    ms[4].isHighlight = true;    // song starts at track bar 16
    ms[8].isHighlight = true;    // natural bar 4+2+3 = 9 → track bar 25; phrase 24 is behind, half 28 is +3 > cap
    const f = directorCut(cur(ms), track());
    expect(f.landed[1]).toMatchObject({ mediaId: "m8", accent: "none", extraBars: 0 });
    expect(f.curation.moments.slice(5, 8).every((m) => m.holdBars === 1)).toBe(true);
  });

  it("slides to a deep onset or phrase when the only labelled drop is too early to support the star", () => {
    const ms = ids(12).map((id) => shot(id));
    ms[9].isHighlight = true;    // 9 bars before it; the labelled drop sits at bar 1
    const f = directorCut(cur(ms), track({ dropSec: 2, sections: [] }));
    expect(f.landed[0].extraBars).toBe(0);
    expect(["phrase", "onset"]).toContain(f.landed[0].accent);
    expect((f.startSec + 9 * 2) % 16).toBe(0);     // the star sits on a phrase start of the track
  });

  it("never stretches more than one bar per shot — a star out of reach stays where the order puts it", () => {
    const ms = ids(6).map((id) => shot(id));
    ms[1].isHighlight = true; ms[3].isHighlight = true;   // one shot between them, phrases 16s apart
    const f = directorCut(cur(ms), track());
    expect(f.landed[1].extraBars).toBeLessThanOrEqual(1);
    expect(f.curation.moments.every((m) => (m.holdBars ?? 1) <= 2)).toBe(true);
  });

  it("honours the user's own start point: the song begins on that bar and stars are landed by holding", () => {
    const ms = ids(12).map((id) => shot(id));
    ms[7].isHighlight = true;
    const f = directorCut(cur(ms), track(), { startSec: 23.2 });
    expect(f.startSec).toBe(24);                          // snapped to the nearest bar start
    // Natural landing = bar 12+7 = 19 (38s); the drop is one bar later → one shot before it holds 2.
    expect(f.landed[0]).toMatchObject({ accent: "drop", extraBars: 1 });
    expect(f.music.dropSec).toBe(40);
  });

  it("starts earlier when the song has no room from the chosen start", () => {
    const ms = ids(20).map((id) => shot(id));
    const f = directorCut(cur(ms), track(), { startSec: 110, closingBars: 2 });
    expect(f.startSec + (21 + 2) * 2).toBeLessThanOrEqual(120 + 1e-6);
  });

  it("compiles to one bar per shot, two per star and ending, every cut on a bar start", () => {
    const ms = ids(10).map((id) => shot(id));
    ms[5].isHighlight = true;
    const f = directorCut(cur(ms), track());
    const music = windowMusicMap(f.music, { startSec: f.startSec, endSec: f.endSec });
    const film = compileEditPlan(composeEditPlan(f.curation), music);
    const fps = film.fps;
    const durs = film.segments.filter((s) => !s.closingLine).map((s) => s.durationFrames / fps);
    expect(durs).toHaveLength(10);
    expect(durs.slice(0, 5).every((d) => Math.abs(d - 2) < 0.05)).toBe(true);  // one bar = 2s
    expect(Math.abs(durs[5] - 4)).toBeLessThan(0.05);                             // the star holds 2 bars
    expect(Math.abs(durs[9] - 4)).toBeLessThan(0.05);                             // so does the ending
    const boom = film.segments.find((s) => s.boom)!;
    expect(boom.mediaId).toBe("m5");
    expect(Math.abs(boom.startFrame / fps - 10)).toBeLessThan(0.05);               // bar 5 = 10s into the film
    expect(music.dropSec).toBe(10);
  });

  it("barGrid falls back to every 4th beat when a map has no downbeats", () => {
    const m = track({ downbeats: undefined });
    expect(barGrid(m).slice(0, 3)).toEqual([0, 2, 4]);
  });
});
