import { readFileSync } from "node:fs";
import sharp from "sharp";
import { join } from "node:path";
import { Timeline } from "../ingest/timeline";
import { parseLooseJson } from "./providers/gemini";

// ─────────────────────────────────────────────────────────────────────────────
// HERO MOMENT — a dedicated, focused pass to find THE single climax the reel builds to (the shot
// the musical drop lands on). The full StoryBrief also picks a drop, but it's one task buried in a
// big multi-part prompt at temperature 0.4, and it wobbles shot-to-shot (it once mislabeled a boat
// as "blowing out candles" and made that the climax). This asks ONE question at low temperature —
// "which photo is the peak?" — which is far steadier, and it prioritises a real celebration (a
// birthday cake, candles, a toast) that the group's likes might undersell.
//
// It returns a mediaId; the caller makes it the drop. Best-effort: null on any failure → the brief's
// own drop pick stands. Runs in parallel with the brief, so it adds ~no wall-clock.
// ─────────────────────────────────────────────────────────────────────────────

export interface HeroOptions {
  apiKey: string;
  model: string;
  mediaDir: string;
  fallbackModel?: string;
  thinkingBudget?: number;   // low keeps this Pro pass fast (it's a focused single-answer task)
  endpoint?: string;
  fetchImpl?: typeof fetch;
}
export interface HeroShot { mediaId: string; file: string }

const DEFAULT_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta";
const TIMEOUT_MS = 90_000;

const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    hero: { type: "string", description: "the mediaId of the single climax photo" },
    reason: { type: "string", description: "one short phrase: why it's the peak" },
  },
  required: ["hero"],
} as const;

export function systemInstruction(): string {
  return [
    "You are choosing THE single emotional climax of a group-trip highlight reel — the one moment the",
    "reel builds up to and lands its biggest musical beat (the 'drop') on. Pick exactly one photo.",
    "",
    "Priority order:",
    "  1. A real CELEBRATION — a birthday cake with lit candles, someone blowing out candles, a toast",
    "     with raised glasses, a group cheering, a surprise, confetti. This is almost always THE moment,",
    "     even when the photo is dark, night-time, or slightly blurry. Look carefully for a cake / candles.",
    "  2. Otherwise the biggest, most joyful WHOLE-GROUP moment — everyone together, arms around each other.",
    "  3. Otherwise the single most emotional or high-energy shot of the trip.",
    "",
    "Answer with that photo's mediaId. Return exactly one.",
  ].join("\n");
}

export async function findHero(shots: HeroShot[], timeline: Timeline, opts: HeroOptions): Promise<string | null> {
  if (!opts.apiKey || !shots.length) return null;
  const parts: unknown[] = [{ text: `TRIP: ${timeline.chatName ?? "group trip"}. ${shots.length} photos below, each labelled with its mediaId. Pick the ONE climax.` }];
  const valid = new Set<string>();
  for (const s of shots) {
    try {
      const raw = readFileSync(join(opts.mediaDir, s.file));
      let data: string;
      try {
        data = (await sharp(raw, { failOn: "none" }).rotate()
          .resize(512, 512, { fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 78 }).toBuffer()).toString("base64");
      } catch { continue; }   // unreadable image — skip it
      parts.push({ text: `mediaId: ${s.mediaId}` });
      parts.push({ inlineData: { mimeType: "image/jpeg", data } });
      valid.add(s.mediaId);
    } catch { /* file missing — skip */ }
  }
  if (!valid.size) return null;

  const body = {
    systemInstruction: { parts: [{ text: systemInstruction() }] },
    contents: [{ role: "user", parts }],
    // Low temperature — this is judgement, and we want it STEADY run to run. A low thinking budget
    // keeps this Pro pass fast (the task is a single focused answer, not deep reasoning).
    generationConfig: { responseMimeType: "application/json", responseSchema: RESPONSE_SCHEMA, temperature: 0.1, thinkingConfig: { thinkingBudget: opts.thinkingBudget ?? 256 } },
  };

  const call = async (model: string): Promise<string | null> => {
    const f = opts.fetchImpl ?? fetch;
    const url = `${opts.endpoint ?? DEFAULT_ENDPOINT}/models/${model}:generateContent?key=${opts.apiKey}`;
    const t = Date.now();
    const res = await f(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Gemini API ${res.status}: ${await res.text().catch(() => "")}`);
    const payload = await res.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[]; usageMetadata?: Record<string, number> };
    const u = payload.usageMetadata ?? {};
    console.error(`\u23f1 hero-pass ${model} +${((Date.now() - t) / 1000).toFixed(1)}s  in=${u.promptTokenCount ?? "?"} think=${u.thoughtsTokenCount ?? 0} out=${u.candidatesTokenCount ?? "?"}`);
    const text = (payload.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("").trim();
    if (!text) return null;
    const parsed = parseLooseJson(text) as { hero?: string; reason?: string };
    return parsed.hero && valid.has(parsed.hero) ? parsed.hero : null;   // ignore a hallucinated id
  };

  try {
    return await call(opts.model);
  } catch (e) {
    if (opts.fallbackModel && opts.fallbackModel !== opts.model) {
      try { return await call(opts.fallbackModel); } catch { return null; }
    }
    return null;
  }
}
