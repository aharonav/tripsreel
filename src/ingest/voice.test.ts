import { describe, it, expect, vi } from "vitest";
import { parseVoiceVerdict, GeminiVoiceClassifier } from "./voice";

const payload = (text: string) => ({ candidates: [{ content: { parts: [{ text }] } }] });

describe("parseVoiceVerdict", () => {
  it("reads the JSON worth flag", () => {
    expect(parseVoiceVerdict(payload('{"worth": true}'))).toBe(true);
    expect(parseVoiceVerdict(payload('{"worth": false}'))).toBe(false);
  });
  it("tolerates code fences", () => {
    expect(parseVoiceVerdict(payload('```json\n{"worth": true}\n```'))).toBe(true);
  });
  it("falls back to yes/no text", () => {
    expect(parseVoiceVerdict(payload("yes, singing"))).toBe(true);
    expect(parseVoiceVerdict(payload("no — just wind"))).toBe(false);
  });
  it("false on empty", () => {
    expect(parseVoiceVerdict({ candidates: [] })).toBe(false);
  });
});

describe("GeminiVoiceClassifier", () => {
  it("defers to the loudness pre-filter (returns true) when the snippet can't be extracted", async () => {
    const fetchImpl = vi.fn();
    const c = new GeminiVoiceClassifier({ apiKey: "K", model: "m", fetchImpl: fetchImpl as unknown as typeof fetch });
    // nonexistent path → ffmpeg snippet fails → classify returns true without calling the API
    const ok = await c.classify({ path: "/nonexistent/clip.mp4", mime: "video/mp4", durationSec: 8, meanDb: -20 });
    expect(ok).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
