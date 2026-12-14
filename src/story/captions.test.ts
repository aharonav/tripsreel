import { describe, it, expect } from "vitest";
import { reattachCaptions } from "./captions";
import type { Curation, CuratedMoment } from "./provider";

const T0 = Date.parse("2026-06-05T12:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

// A phash is a BIT STRING (see usablePhash — it counts "1" characters). Same bits = same scene.
const SCENE_A = "1111111100000000", SCENE_B = "0000000011111111";
const shot = (id: string, caption?: string, phash = SCENE_A): CuratedMoment =>
  ({ mediaId: id, role: "journey", energy: "warm", phash, ...(caption ? { caption: { media: id, text: caption, sender: "Maya" } } : {}) }) as CuratedMoment;
const cur = (moments: CuratedMoment[]): Curation => ({ moments } as Curation);

// a=0min, b=10min, c=20min, d=2 days later
const tsOf = new Map([["a", at(0)], ["b", at(10)], ["c", at(20)], ["d", at(2880)]]);

describe("captions survive the cut", () => {
  it("moves a cut photo's message to another frame of the SAME scene", () => {
    const pool = cur([shot("a"), shot("b", "best sunset of the year"), shot("c")]);
    const out = reattachCaptions(cur([shot("a"), shot("c")]), pool, tsOf);
    // b (10min) is equidistant from a and c; nearest-wins picks the first it finds — either is
    // correct, what matters is that the message is still IN the reel.
    expect(out.moments.filter((m) => m.caption?.text)).toHaveLength(1);
    expect(out.moments.find((m) => m.caption?.text)?.caption?.text).toBe("best sunset of the year");
  });

  it("never overwrites a caption a kept shot already has", () => {
    const pool = cur([shot("a", "keep me"), shot("b", "orphan"), shot("c")]);
    const out = reattachCaptions(cur([shot("a", "keep me"), shot("c")]), pool, tsOf);
    expect(out.moments[0].caption?.text).toBe("keep me");
    expect(out.moments[1].caption?.text).toBe("orphan");
  });

  it("drops a message rather than moving it to a different day", () => {
    const pool = cur([shot("d", "from another day"), shot("a")]);
    const out = reattachCaptions(cur([shot("a")]), pool, tsOf);
    expect(out.moments[0].caption).toBeUndefined();
  });

  it("never moves a message onto a DIFFERENT picture, however close in time", () => {
    // Shipped and immediately wrong: "מבוגר אחראי" (a joke about one specific photo) landed four
    // photos later on a picture of nobody. Minutes apart is not the same moment.
    const pool = cur([shot("b", "מבוגר אחראי", SCENE_A), shot("c", undefined, SCENE_B)]);
    const out = reattachCaptions(cur([shot("c", undefined, SCENE_B)]), pool, tsOf);
    expect(out.moments[0].caption).toBeUndefined();
  });

  it("stays silent when the photo has no usable hash to compare", () => {
    const flat = "0000000000000000";   // degenerate — carries no information (see usablePhash)
    const pool = cur([shot("b", "orphan", flat), shot("c", undefined, flat)]);
    const out = reattachCaptions(cur([shot("c", undefined, flat)]), pool, tsOf);
    expect(out.moments[0].caption).toBeUndefined();
  });

  it("leaves the send-off alone — it owns the closing card", () => {
    const sendOff = { ...shot("b", "thanks everyone"), caption: { media: "b", text: "thanks everyone", sender: "Maya", role: "send_off" } } as CuratedMoment;
    const out = reattachCaptions(cur([shot("a"), shot("c")]), cur([shot("a"), sendOff, shot("c")]), tsOf);
    expect(out.moments.every((m) => !m.caption?.text)).toBe(true);
  });

  it("is a no-op when every caption's photo made the cut", () => {
    const c = cur([shot("a", "one"), shot("b", "two")]);
    expect(reattachCaptions(c, c, tsOf)).toBe(c);   // same reference — nothing rebuilt downstream
  });

  it("gives two orphans two different shots", () => {
    const pool = cur([shot("a", "first"), shot("b", "second"), shot("c")]);
    const out = reattachCaptions(cur([shot("c"), { ...shot("a") } as CuratedMoment]), pool, tsOf);
    const texts = out.moments.map((m) => m.caption?.text).filter(Boolean);
    expect(new Set(texts).size).toBe(texts.length);
  });
});
