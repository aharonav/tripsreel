import { describe, it, expect } from "vitest";
import { candidateMessages, isHandpicked, buildParts, HANDPICKED_MAX } from "./captionmatch";
import type { Timeline, Message } from "../ingest/timeline";

const msg = (i: number, hhmm: string, text = `message ${i}`): Message =>
  ({ id: `msg${i}`, timestamp: `2026-06-03T${hhmm}:00`, sender: "Maya", text });
const tl = (messages: Message[]): Timeline => ({ source: "whatsapp", media: [], messages });

describe("caption candidates — a whole chat vs a few pasted messages", () => {
  it("a whole chat: only messages within the window, capped", () => {
    const many = Array.from({ length: HANDPICKED_MAX + 20 }, (_, i) => msg(i, `${String(8 + Math.floor(i / 6)).padStart(2, "0")}:${String((i % 6) * 10).padStart(2, "0")}`));
    const c = candidateMessages(tl(many), { mediaId: "p", file: "p.jpg", timestamp: "2026-06-03T09:00:00" }, 30, 8);
    expect(c.length).toBeLessThanOrEqual(8);
    expect(c.every((m) => Math.abs(Date.parse(m.timestamp) - Date.parse("2026-06-03T09:00:00")) <= 30 * 60_000)).toBe(true);
  });

  it("a whole chat: a photo with no capture time gets nothing (unchanged)", () => {
    const many = Array.from({ length: HANDPICKED_MAX + 5 }, (_, i) => msg(i, "10:00"));
    expect(candidateMessages(tl(many), { mediaId: "p", file: "p.jpg" }, 90, 8)).toEqual([]);
  });

  it("pasted messages: EVERY one is offered — even to a photo whose capture time WhatsApp stripped", () => {
    const pasted = Array.from({ length: 12 }, (_, i) => msg(i, `${String(9 + i).padStart(2, "0")}:00`));
    expect(isHandpicked(tl(pasted))).toBe(true);
    expect(candidateMessages(tl(pasted), { mediaId: "p", file: "p.jpg" }, 90, 8)).toHaveLength(12);
  });

  it("pasted messages: with a known time, nearest first — but none dropped by the window", () => {
    const pasted = [msg(1, "09:00"), msg(2, "20:00"), msg(3, "12:10")];
    const c = candidateMessages(tl(pasted), { mediaId: "p", file: "p.jpg", timestamp: "2026-06-03T12:00:00" }, 90, 8);
    expect(c.map((m) => m.id)).toEqual(["msg3", "msg1", "msg2"]);
  });

  it("the model is told the messages were hand-picked", async () => {
    const { parts } = await buildParts([{ mediaId: "p", file: "missing.jpg" }], tl([msg(1, "09:00")]),
      { apiKey: "x", mediaDir: "/nonexistent" } as never, () => { throw new Error("no file"); });
    expect(JSON.stringify(parts)).toMatch(/HAND-PICKED/);
  });
});
