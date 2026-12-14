import { describe, it, expect } from "vitest";
import { pickHero, scoreHero, replyWeight } from "./heropick";

const sig = (replies: string[], extra: Partial<Parameters<typeof scoreHero>[0]> = {}) =>
  ({ replies, ...extra });

describe("the drop goes to the moment the group talked about", () => {
  it("picks the most-discussed photo on a trip with no occasion at all", () => {
    // A beach week: no cake, no birthday words, nothing for the old rule to fire on.
    const out = pickHero(new Map([
      ["breakfast", sig(["nice"])],
      ["summit", sig(["🔥🔥", "אין עליכם", "we actually made it", "לגמרי"])],
      ["drive", sig([])],
    ]));
    expect(out?.mediaId).toBe("summit");
  });

  it("still lands on the birthday when there is one", () => {
    const out = pickHero(new Map([
      ["beach", sig(["nice one", "yes"])],
      ["cake", sig(["מזל טוב!"], { celebrationFlag: "cake_candles" })],
    ]));
    expect(out?.mediaId).toBe("cake");
    expect(out?.why).toContain("cake_candles");
  });

  it("ignores logistics that merely followed a photo", () => {
    // The old proximity rule counts any text after a photo. A question is a conversation.
    expect(replyWeight("what time is dinner?")).toBe(0);
    const out = pickHero(new Map([
      ["menu", sig(["what time is dinner?", "where do we meet?", "who is driving?"])],
      ["jump", sig(["😂😂"])],
    ]));
    expect(out?.mediaId).toBe("jump");
  });

  it("counts a short exclamation for more than a sentence", () => {
    expect(replyWeight("🤣")).toBeGreaterThan(replyWeight("we should go back there next year honestly"));
  });

  it("uses the vision pick only to break a tie", () => {
    const tie = pickHero(new Map([
      ["a", sig(["great"])],
      ["b", sig(["great"], { aiPick: true })],
    ]));
    expect(tie?.mediaId).toBe("b");
    // …but it cannot outvote a moment the group actually reacted to.
    const loud = pickHero(new Map([
      ["a", sig(["🔥", "wow", "מדהים", "יפה"])],
      ["b", sig([], { aiPick: true })],
    ]));
    expect(loud?.mediaId).toBe("a");
  });

  it("returns null when the chat is silent and nothing was flagged", () => {
    expect(pickHero(new Map([["a", sig([])], ["b", sig(["?"])]]))).toBeNull();
  });

  it("is deterministic on a tie, so re-rolls don't wobble", () => {
    const m = new Map([
      ["late", sig(["nice"], { postedAt: 200 })],
      ["early", sig(["nice"], { postedAt: 100 })],
    ]);
    expect(pickHero(m)?.mediaId).toBe("early");
    expect(pickHero(new Map([...m].reverse()))?.mediaId).toBe("early");
  });

  it("explains itself for the worker log", () => {
    const out = pickHero(new Map([["x", sig(["🎉 מזל טוב"], { celebrationFlag: "toast", aiPick: true })]]));
    expect(out?.why).toBe("1 reaction + celebration words + toast + AI visual pick");
  });
});
