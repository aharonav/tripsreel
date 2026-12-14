import { describe, it, expect } from "vitest";
import { pickHighlight, windowMusicMap } from "./highlight";
import { MusicMap } from "./beatmap";

// A 60s track: low-energy verse 0–20s, a drop at 20s, high-energy CHORUS 20–40s, outro 40–60s.
const beats = Array.from({ length: 120 }, (_, i) => +(i * 0.5).toFixed(3)); // 0..59.5
const downbeats = Array.from({ length: 30 }, (_, i) => i * 2);
const phraseBoundaries = Array.from({ length: 15 }, (_, i) => i * 4);
const music: MusicMap = {
  durationSec: 60, beats, downbeats, phraseBoundaries,
  dropSec: 20, buildStartSec: 16,
  sections: [
    { startSec: 0, endSec: 20, label: "verse", energy: 0.1 },
    { startSec: 20, endSec: 40, label: "chorus", energy: 0.9 },
    { startSec: 40, endSec: 60, label: "outro", energy: 0.3 },
  ],
};

describe("pickHighlight — selects the catchy part (chorus / פזמון)", () => {
  it("leads in just before the drop so build→drop→chorus all play (not the intro)", () => {
    const h = pickHighlight(music, 16); // default dropRel 1/3
    expect(h.startSec).toBe(16);        // build start: 4s build → drop@20 → 12s chorus
    expect(h.endSec).toBe(32);
  });

  it("places the drop later in the window when the content peaks late (dropRel)", () => {
    const h = pickHighlight(music, 16, { dropRel: 0.75 });
    // drop@20 should sit ~3/4 in → window starts ~12 ([12,28], rel = 8/16 = 0.5 is closest phrase)
    expect(h.startSec).toBeLessThan(16);
  });

  it("snaps the start to a phrase boundary", () => {
    const h = pickHighlight(music, 16);
    expect(phraseBoundaries).toContain(h.startSec);
  });

  it("returns the whole track when the cut is longer than the song", () => {
    expect(pickHighlight(music, 120)).toEqual({ startSec: 0, endSec: 60 });
  });

  it("prefers a window containing the drop when energy is flat", () => {
    const flat: MusicMap = { durationSec: 60, beats, downbeats, phraseBoundaries, dropSec: 32 };
    const h = pickHighlight(flat, 8);
    expect(h.startSec).toBeLessThanOrEqual(32);
    expect(h.endSec).toBeGreaterThanOrEqual(32); // window straddles the drop
  });

  it("uses the fine energy curve over coarse sections to find the loudest part", () => {
    // 0.5s bins over 60s; a loud 8s chorus exactly at [44,52) that coarse sections would miss
    const energyHopSec = 0.5;
    const energyCurve = Array.from({ length: 120 }, (_, i) => (i >= 88 && i < 104 ? 1.0 : 0.1));
    const m: MusicMap = { durationSec: 60, beats, downbeats, phraseBoundaries, energyCurve, energyHopSec };
    const h = pickHighlight(m, 8);
    expect(h.startSec).toBe(44); // lands on the loud window (44s = phrase boundary)
    expect(h.endSec).toBe(52);
  });
});

describe("windowMusicMap — re-zeroes the structure to the window", () => {
  it("shifts beats/phrases to start at 0 and clips to the window", () => {
    const w = windowMusicMap(music, { startSec: 20, endSec: 36 });
    expect(w.durationSec).toBe(16);
    expect(w.beats[0]).toBe(0);                 // 20s → 0
    expect(Math.max(...w.beats)).toBeLessThanOrEqual(16);
    expect(w.phraseBoundaries).toContain(0);
  });

  it("shifts the drop into window-relative time (or drops it if outside)", () => {
    const inWin = windowMusicMap(music, { startSec: 16, endSec: 40 });
    expect(inWin.dropSec).toBe(4);              // 20s drop → 4s into the window
    const after = windowMusicMap(music, { startSec: 24, endSec: 40 });
    expect(after.dropSec).toBeUndefined();      // 20s drop is before this window
  });

  it("clips sections to the window with shifted bounds", () => {
    const w = windowMusicMap(music, { startSec: 20, endSec: 40 });
    const chorus = w.sections!.find((s) => s.label === "chorus")!;
    expect(chorus.startSec).toBe(0);
    expect(chorus.endSec).toBe(20);
  });
});
