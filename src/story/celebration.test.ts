import { describe, it, expect } from "vitest";
import { pickCelebrationHero } from "./celebration";

const T = Date.parse("2026-06-05T20:00:00Z");
const min = (n: number) => T + n * 60_000;

// A real birthday in a group chat: cake photos go up, a few more snaps follow, then somebody
// writes the thank-you — which ingest attaches to the LAST photo posted, not the cake.
const postedAt = new Map([
  ["cake", min(0)],
  ["table", min(3)],
  ["selfie", min(6)],      // ← the thank-you message lands here
  ["nextday", min(1000)],
]);
const notes = new Map<string, string | undefined>([
  ["cake", "cake_candles"],
  ["table", "toast"],
  ["selfie", "none"],
  ["nextday", "cake_candles"],
]);

describe("the drop lands on the birthday, not on the thank-you", () => {
  it("moves the hero back to the candles", () => {
    expect(pickCelebrationHero("selfie", postedAt, notes)).toBe("cake");
  });

  it("prefers candles over a toast in the same run-up", () => {
    expect(pickCelebrationHero("selfie", postedAt, notes)).not.toBe("table");
  });

  it("leaves the chat's choice alone when it IS the flagged shot", () => {
    expect(pickCelebrationHero("cake", postedAt, notes)).toBe("cake");
  });

  it("never reaches back to another day's celebration", () => {
    // "nextday" is flagged but 16 hours later — outside the look-back, and reacting to a message
    // from tonight with tomorrow's cake would be worse than the imperfect original.
    expect(pickCelebrationHero("nextday", postedAt, notes)).toBe("nextday");
  });

  it("invents nothing when no photo nearby is a celebration", () => {
    const plain = new Map<string, string | undefined>([["cake", "none"], ["table", "none"], ["selfie", "none"]]);
    expect(pickCelebrationHero("selfie", postedAt, plain)).toBe("selfie");
  });

  it("is a no-op when the photo was never posted in the chat", () => {
    expect(pickCelebrationHero("ghost", postedAt, notes)).toBe("ghost");
  });

  it("respects a tighter look-back window", () => {
    // 2-minute window: the cake (6 min earlier) is out of reach.
    expect(pickCelebrationHero("selfie", postedAt, notes, 120)).toBe("selfie");
  });
});
