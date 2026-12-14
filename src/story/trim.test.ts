import { describe, it, expect } from "vitest";
import { applyEdits } from "./edits";
import { trimCuration, shotsForSeconds, dedupeScenes } from "./trim";
import { Curation } from "./provider";

const tsOf = new Map([
  ["a", "2026-06-01T10:00"], ["b", "2026-06-02T10:00"],
  ["c", "2026-06-03T10:00"], ["NEW", "2026-06-02T12:00"], ["z", "2026-06-04T10:00"],
]);

const curation = { moments: [
  { mediaId: "a", role: "hook", energy: "warm" },
  { mediaId: "b", role: "journey", energy: "warm" },
  { mediaId: "c", role: "peak", energy: "high", isDrop: true },
  { mediaId: "z", role: "send_off", energy: "calm" },
] } as unknown as Curation;

describe("trimCuration ordering", () => {
  // Regression: applyEdits APPENDS a newly pinned photo, and trimCuration used to early-return
  // unsorted when the curation already fit the target — so an added photo landed AFTER the
  // send_off and the reel ended on it instead of the group shot.
  it("places an added photo chronologically even when no trimming is needed", () => {
    const edited = applyEdits(curation, { pin: ["NEW"] });
    expect(edited.moments.map((m) => m.mediaId)).toEqual(["a", "b", "c", "z", "NEW"]); // appended

    const out = trimCuration(edited, 36, tsOf);   // 5 moments <= 36 → the fits path
    expect(out.moments.map((m) => m.mediaId)).toEqual(["a", "b", "NEW", "c", "z"]);
  });

  it("holds the send_off last in both the fits and the trims path", () => {
    const edited = applyEdits(curation, { pin: ["NEW"] });
    for (const target of [36, 3]) {
      const out = trimCuration(edited, target, tsOf);
      expect(out.moments[out.moments.length - 1].role).toBe("send_off");
    }
  });

  it("keeps must-include shots when trimming hard", () => {
    const edited = applyEdits(curation, { pin: ["NEW"] });
    const out = trimCuration(edited, 3, tsOf);
    expect(out.moments.map((m) => m.mediaId)).toContain("NEW");
    expect(out.moments.some((m) => m.isDrop)).toBe(true);   // the climax survives a hard trim
  });

  it("maps reel length to shot count at ~2.5s per shot", () => {
    expect(shotsForSeconds(30)).toBe(12);
    expect(shotsForSeconds(60)).toBe(24);
    expect(shotsForSeconds(90)).toBe(36);
  });
});

describe("trimCuration person variety", () => {
  const tsOf = new Map([
    ["hook","2026-06-01T10:00"], ["a","2026-06-02T10:00"], ["b","2026-06-02T12:00"],
    ["c","2026-06-03T10:00"], ["drop","2026-06-04T10:00"], ["z","2026-06-05T10:00"],
  ]);
  // Dany (person 7) has THREE solo close-ups; only one should survive.
  const curation = { moments: [
    { mediaId: "hook", role: "hook", energy: "warm", peopleCount: 1, people: [7] },
    { mediaId: "a", role: "journey", energy: "warm", peopleCount: 1, people: [7] },
    { mediaId: "b", role: "journey", energy: "warm", peopleCount: 1, people: [7] },
    { mediaId: "c", role: "journey", energy: "warm", peopleCount: 1, people: [3] },
    { mediaId: "drop", role: "peak", energy: "high", isDrop: true, peopleCount: 2, people: [3, 4] },
    { mediaId: "z", role: "send_off", energy: "calm", peopleCount: 4, people: [1, 2, 3, 4] },
  ] } as unknown as Curation;

  it("does not show the same person in two solo close-ups", () => {
    const out = trimCuration(curation, 4, tsOf);
    const solo7 = out.moments.filter((m) => m.people?.length === 1 && m.people[0] === 7);
    expect(solo7.length).toBe(1);   // Dany appears solo at most once (the hook)
  });
});

describe("same-scene dedup — the same photo shared twice hours apart", () => {
  // Real case: a Paros shot posted at 12:50 and again at 16:00 — pixel-identical (phash distance
  // 0) but 3h apart, so the 150s burst window never compared them and the reel showed it twice.
  const P = "0010010000000000001001000000000000100100000000000010010000000000";
  const near = P.slice(0, 63) + (P[63] === "0" ? "1" : "0");        // distance 1 → also a dup
  const far = "1".repeat(8) + P.slice(8);                            // distance ~8 → a real other shot
  const moments = [
    { mediaId: "a", role: "hook", energy: "high", phash: P, peopleCount: 2, people: [1, 2] },
    { mediaId: "b", role: "journey", energy: "high", phash: far, peopleCount: 2, people: [3, 4] },
    { mediaId: "c", role: "journey", energy: "high", phash: near, peopleCount: 2, people: [5, 6] },
    { mediaId: "d", role: "journey", energy: "high", phash: P, peopleCount: 2, people: [7, 8] },
    { mediaId: "e", role: "send_off", energy: "warm", phash: far.slice(0, 60) + "1010", peopleCount: 3, people: [1, 3, 5] },
  ] as Curation["moments"];
  const cur: Curation = { title: "t", template: "cinematic", music: "m.mp3", moments };
  const ts = new Map(moments.map((m, i) => [m.mediaId, `2026-06-04T1${i}:00:00`]));

  it("keeps one copy of a repeated scene and never re-adds it", () => {
    const out = trimCuration(cur, 4, ts).moments.map((m) => m.mediaId);
    expect(out).toContain("a");          // first copy stays (it's the hook)
    expect(out).not.toContain("d");      // exact repeat dropped
    expect(out).not.toContain("c");      // distance-1 repeat dropped too
    expect(out).toContain("b");          // a genuinely different shot survives
  });

  it("does not collapse visually different shots (threshold stays tight)", () => {
    const distinct = Array.from({ length: 8 }, (_, i) => {
      // Flip a DIFFERENT pair of bits per shot → every pairwise distance is 4, well outside the
      // ≤1 duplicate rule (the measured population median on a real trip is 8).
      const bits = P.split("");
      bits[i * 2] = bits[i * 2] === "0" ? "1" : "0";
      bits[i * 2 + 1] = bits[i * 2 + 1] === "0" ? "1" : "0";
      return {
        mediaId: `x${i}`, role: "journey", energy: "high",
        phash: bits.join(""), peopleCount: 2, people: [i * 2, i * 2 + 1],
      };
    }) as Curation["moments"];
    const c2: Curation = { title: "t", template: "cinematic", music: "m.mp3", moments: distinct };
    const ts2 = new Map(distinct.map((m, i) => [m.mediaId, `2026-06-04T${10 + i}:00:00`]));
    expect(trimCuration(c2, 8, ts2).moments.length).toBeGreaterThanOrEqual(6);
  });
});

describe("uninformative hashes never dedup (the birthday-cake bug)", () => {
  // MEASURED on a real 252-photo trip: smooth shots (sky, sea, a night moon) hash to nearly
  // all-zeros — 9 photos shared one identical all-zero hash and 48 of 227 carried ≤4 minority
  // bits. At distance ≤1 they all looked like copies of each other, and the birthday CAKE was
  // hidden from the strip as a "duplicate" of a moon shot. A hash that says nothing must not vote.
  const flat = "0".repeat(64);                                   // smooth photo → no information
  const nearFlat = "0".repeat(60) + "1000";                      // 1 minority bit
  const cake = "0".repeat(56) + "10001000";                      // 2 minority bits (real case: 4)
  const real = ("1100101001011010".repeat(4));                   // a normal, information-rich hash
  const m = (id: string, phash: string): Curation["moments"][number] =>
    ({ mediaId: id, role: "journey", energy: "high", phash, peopleCount: 2, people: [1, 2] });

  it("keeps visually unrelated smooth photos that happen to share a degenerate hash", () => {
    const kept = dedupeScenes([m("sky", flat), m("sea", flat), m("moon", nearFlat), m("cake", cake)]);
    expect(kept.map((x) => x.mediaId)).toEqual(["sky", "sea", "moon", "cake"]);
  });

  it("still collapses a genuine duplicate whose hash carries information", () => {
    const kept = dedupeScenes([m("shot", real), m("shot-again", real), m("cake", cake)]);
    expect(kept.map((x) => x.mediaId)).toEqual(["shot", "cake"]);
  });
});
