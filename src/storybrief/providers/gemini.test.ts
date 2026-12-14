import { describe, it, expect, vi } from "vitest";
import {
  GeminiBriefProvider, selectCandidateImages, parseBriefResponse,
} from "./gemini";
import { Timeline } from "../../ingest/timeline";

function timeline(): Timeline {
  return {
    source: "whatsapp",
    chatName: "crew",
    media: [
      { id: "m1", file: "a.jpg", type: "image", source: "whatsapp", placement: "message", included: true, timestamp: "2026-06-02T10:00:00" },
      { id: "m2", file: "b.jpg", type: "image", source: "whatsapp", placement: "message", included: true, timestamp: "2026-06-02T12:00:00" },
      { id: "m3", file: "c.jpg", type: "image", source: "whatsapp", placement: "message", included: true, timestamp: "2026-06-02T14:00:00" },
      { id: "v1", file: "v.mp4", type: "video", source: "whatsapp", placement: "message", included: true, timestamp: "2026-06-02T15:00:00" },
    ],
    messages: [
      { id: "x1", timestamp: "2026-06-02T12:05:00", sender: "B", text: "love it", repliesToMediaId: "m2" },
    ],
  };
}
const signals = { replyCounts: new Map([["m2", 3]]) };

const FAKE_BRIEF = {
  trip: { destination: "Paros", group: "crew", window: { start: "2026-06-02", end: "2026-06-02" },
    vibe: "fun", atmosphere_match: { music_feel: "driving", bpm: 120 } },
  places: [{ name: "day 1", media: ["m1", "m2", "m3"] }],
  events: [{ name: "the moment", type: "emotional_peak", media: ["m2"], place_on: "drop" }],
  crowd_favorites: [{ media: "m2", reactions: 3, must_include: true }],
  captions: [{ media: "m2", text: "love it", sender: "B", reacted_to: true }],
};

describe("Gemini provider — pure helpers", () => {
  it("selects images only, prioritises reacted shots, presents chronologically", () => {
    const picks = selectCandidateImages(timeline(), signals, 2);
    expect(picks.every((m) => m.type === "image")).toBe(true); // no video
    expect(picks.map((m) => m.id)).toContain("m2");            // reacted shot kept under the cap
    const ts = picks.map((m) => m.timestamp!);
    expect([...ts]).toEqual([...ts].sort());                    // chronological order
  });

  it("parses a Gemini JSON payload (and strips code fences) into a validated StoryBrief", () => {
    const payload = { candidates: [{ content: { parts: [{ text: "```json\n" + JSON.stringify(FAKE_BRIEF) + "\n```" }] } }] };
    const brief = parseBriefResponse(payload);
    expect(brief.trip.destination).toBe("Paros");
    expect(brief.events[0].place_on).toBe("drop");
  });

  it("throws on an empty response", () => {
    expect(() => parseBriefResponse({ candidates: [] })).toThrow(/no text/i);
  });
});

describe("Gemini provider — generate() over a stubbed API", () => {
  it("posts to the model endpoint and returns a validated brief (no real network)", async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toContain("/models/test-model:generateContent");
      expect(url).toContain("key=KEY");
      return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(FAKE_BRIEF) }] } }] }) } as Response;
    });
    const provider = new GeminiBriefProvider({
      apiKey: "KEY", model: "test-model", mediaDir: "/nonexistent", fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const brief = await provider.generate(timeline(), signals);
    expect(provider.name).toBe("gemini");
    expect(brief.crowd_favorites[0].media).toBe("m2");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("surfaces API errors", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 403, text: async () => "no key" }) as Response);
    const provider = new GeminiBriefProvider({ apiKey: "KEY", model: "m", mediaDir: "/x", fetchImpl: fetchImpl as unknown as typeof fetch });
    await expect(provider.generate(timeline(), signals)).rejects.toThrow(/403/);
  });
});
