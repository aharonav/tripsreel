import { buildCollage, CollageItem } from "./collage";

// ─────────────────────────────────────────────────────────────────────────────
// TRIAGE — one dense contact sheet, one cheap call, coarse verdicts only.
//
// A 236-tile sheet is ~5376x3072, but vision APIs downscale to roughly 1.5MP before the model sees
// anything, so each photo effectively arrives as a ~70x90 thumbnail. Measured the hard way: asking
// this sheet to pick the emotional climax FAILED — it put the drop on a plate of food and lost the
// birthday, because at that size the model pattern-matches scene types instead of seeing detail.
//
// So ask it only what survives at 70px — "is this a screenshot / a document / an empty room / food /
// people?" — and use it to DISCARD. What's left goes to the deep pass at a resolution where faces
// are actually distinguishable. Cheap: ~1.2k input tokens for the whole trip.
//
// Everything here is best-effort. A failure returns an empty verdict set and the pipeline proceeds
// with every photo, exactly as before.
// ─────────────────────────────────────────────────────────────────────────────

export type TriageKind = "document" | "screenshot";

export interface TriageOptions {
  apiKey: string;
  model?: string;
  mediaDir: string;
  cell?: number;
  endpoint?: string;
  fetchImpl?: typeof fetch;
}

const DEFAULT_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta";
const TIMEOUT_MS = 60_000;

// Ask ONLY for the throwaways. Classifying all ~173 tiles made the model emit ~2,900 tokens and the
// call took 21-37s — the cost here is generation, not the image. Listing just the discards is ~150
// tokens and a few seconds, and it's the only output we actually use.
//
// And only the UNAMBIGUOUS categories. An earlier version also discarded "empty rooms": at ~70px it
// called a photo of a woman "empty", which is exactly the kind of mistake that quietly deletes
// someone's memory. Text and screen UI are unmistakable at any size; judging whether a room is
// "empty" is not.
const INSTRUCTION = [
  "This is a contact sheet of every photo from ONE group trip. Each tile is labelled in its",
  "top-left corner with its mediaId in green (e.g. \"m184\").",
  "",
  "Find ONLY the tiles that are not photographs of the trip at all:",
  "  \"document\"   = the content is TEXT: a printed page, menu, receipt, ticket, itinerary, price list.",
  "  \"screenshot\" = a phone or computer screen: a chat, map, booking confirmation, app UI, web page.",
  "",
  "List nothing else. If a tile shows ANY person, place, food or object — even a dull or empty-looking",
  "room — leave it out. When in doubt, leave it out: a wrong removal deletes someone's memory.",
].join("\n");

const SCHEMA = {
  type: "object",
  properties: {
    discard: {
      type: "array",
      description: "mediaIds that are documents or screenshots — nothing else",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          kind: { type: "string", enum: ["document", "screenshot"] },
        },
        required: ["id", "kind"],
      },
    },
  },
  required: ["discard"],
} as const;

// Deliberately narrow — see INSTRUCTION. Only text and screen UI, which are unmistakable even in a
// thumbnail. Anything requiring judgement is left for the deep pass, which sees real resolution.
export const DISCARD: ReadonlySet<TriageKind> = new Set<TriageKind>(["document", "screenshot"]);

export async function triage(items: CollageItem[], opts: TriageOptions): Promise<Map<string, TriageKind>> {
  const out = new Map<string, TriageKind>();
  if (!opts.apiKey || !items.length) return out;
  const t0 = Date.now();
  const sheet = await buildCollage(items, { mediaDir: opts.mediaDir, cell: opts.cell ?? 256, maxCells: 400 });
  if (!sheet.ids.length) return out;

  const model = opts.model || "gemini-flash-latest";
  const f = opts.fetchImpl ?? fetch;
  const url = `${opts.endpoint ?? DEFAULT_ENDPOINT}/models/${model}:generateContent?key=${opts.apiKey}`;
  try {
    const res = await f(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: INSTRUCTION }, { inlineData: { mimeType: "image/jpeg", data: sheet.jpeg.toString("base64") } }] }],
        // Gemini REJECTS thinkingBudget: 0 on the -latest Flash alias with a bare
        // "400 INVALID_ARGUMENT" (verified 2026-08-02: 0 → 400, 1 → 200 with thoughtsTokenCount 0). The
        // minimum accepted value buys the same "don't think, just look" behaviour, so use 1 rather than
        // dropping the field — omitting it entirely turns thinking ON (measured 240 thought tokens and
        // 2.5x the latency), which across 15-40 parallel calls is neither free nor faster.
        generationConfig: { temperature: 0, responseMimeType: "application/json", responseSchema: SCHEMA, thinkingConfig: { thinkingBudget: 1 } },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Gemini API ${res.status}`);
    const payload = await res.json() as { usageMetadata?: Record<string, number>; candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const txt = (payload.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
    const valid = new Set(sheet.ids);
    for (const t of (JSON.parse(txt).discard ?? []) as { id?: string; kind?: TriageKind }[]) {
      if (t.id && t.kind && valid.has(t.id)) out.set(t.id, t.kind);
    }
    const u = payload.usageMetadata ?? {};
    console.error(`⏱ triage ${sheet.ids.length} tiles in ${((Date.now() - t0) / 1000).toFixed(1)}s — ${out.size} junk tiles found  in=${u.promptTokenCount ?? "?"} out=${u.candidatesTokenCount ?? "?"}`);
  } catch (e) {
    console.error(`triage failed (${(e as Error)?.message ?? e}) — keeping every photo`);
  }
  return out;
}
