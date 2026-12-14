import { describe, it, expect } from "vitest";
import { parseChat, parseStamp } from "./parse";

describe("parseStamp", () => {
  it("parses iOS bracket stamps (day-first)", () => {
    expect(parseStamp("03/06/2026, 14:23:11", true)).toBe("2026-06-03T14:23:11");
  });
  it("parses Android 12-hour with AM/PM", () => {
    expect(parseStamp("6/3/26, 2:23 PM", false)).toBe("2026-06-03T14:23:00");
  });
  it("parses ISO-style YYYY-MM-DD", () => {
    expect(parseStamp("2026-06-03, 9:05", true)).toBe("2026-06-03T09:05:00");
  });
  it("handles midnight 12 AM", () => {
    expect(parseStamp("03/06/2026, 12:00:00 AM", true)).toBe("2026-06-03T00:00:00");
  });
  it("returns empty on garbage", () => {
    expect(parseStamp("not a date", true)).toBe("");
  });
});

describe("parseChat", () => {
  const ios = [
    "[03/06/2026, 14:20:00] שירלי: ‎<attached: IMG-20260603-WA0007.jpg>",
    "[03/06/2026, 14:21:00] שרון מנחם: איזה כיף!",
    "[03/06/2026, 14:22:00] דני: line one",
    "continued line two",
  ].join("\n");

  it("parses iOS lines, senders and an attachment filename", () => {
    const lines = parseChat(ios, { dayFirst: true });
    expect(lines).toHaveLength(3);
    expect(lines[0].sender).toBe("שירלי");
    expect(lines[0].attachedFile).toBe("IMG-20260603-WA0007.jpg");
    expect(lines[1].text).toBe("איזה כיף!");
  });

  it("folds continuation lines into the previous message", () => {
    const lines = parseChat(ios, { dayFirst: true });
    expect(lines[2].text).toBe("line one\ncontinued line two");
  });

  it("parses the Android dash format", () => {
    const android = "03/06/2026, 14:20 - Dana: hello\n6/3/26, 2:25 PM - Dana: IMG_20260603_142500.jpg (file attached)";
    const lines = parseChat(android);
    expect(lines[0].sender).toBe("Dana");
    expect(lines[1].attachedFile).toBe("IMG_20260603_142500.jpg");
  });

  it("auto-detects day-first when a day > 12 appears", () => {
    const lines = parseChat("[25/06/2026, 10:00:00] A: hi");
    expect(lines[0].timestamp).toBe("2026-06-25T10:00:00");
  });
});

// PASTED HIGHLIGHTS: what WhatsApp puts on the clipboard when several messages are selected and
// copied (it adds time + sender; a single copied message is bare text and can't be placed).
describe("parseChat — messages copied out of WhatsApp", () => {
  it("Android copy: [time, date] Sender: text", () => {
    const out = parseChat("[13:17, 19/08/2026] Maya: we are actually doing this ✈️\n[13:20, 19/08/2026] Dan: lets goooo");
    expect(out.map((l) => [l.timestamp, l.sender, l.text])).toEqual([
      ["2026-08-19T13:17:00", "Maya", "we are actually doing this ✈️"],
      ["2026-08-19T13:20:00", "Dan", "lets goooo"],
    ]);
  });

  it("iPhone copy: [date, time] Sender: text — with a multi-line message", () => {
    const out = parseChat("[19/08/2026, 21:04:11] Maya: best sunset of my life\nno filter\n[19/08/2026, 21:05:02] Dan: 🔥");
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ timestamp: "2026-08-19T21:04:11", sender: "Maya", text: "best sunset of my life\nno filter" });
  });

  it("12-hour clocks", () => {
    const out = parseChat("[9:04 pm, 19/08/2026] Maya: sunset");
    expect(out[0].timestamp).toBe("2026-08-19T21:04:00");
  });
});
