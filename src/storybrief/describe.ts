import sharp from "sharp";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// ─────────────────────────────────────────────────────────────────────────────
// PHOTO INDEX — a one-line description of EVERY trip photo, from parallel Flash calls.
//
// The brief can only name photos it was SHOWN (the journey is built from places[].media), so the
// image cap was the real ceiling on the reel: with 236 eligible photos and a 64-image budget, 172
// were structurally unreachable. Sending all 236 as images is slow and expensive; sending them as
// one collage loses the dim shots to a wall of bright ones (measured: it dropped the birthday).
//
// So: describe them all in text (~34 tokens each, ~8k for a whole trip) and hand that index to the
// brief ALONGSIDE the real images. Pro keeps its visual judgement on the shots it sees, and can now
// also reach the ones it doesn't — which is what the cap was hiding.
//
// Measured: 236 photos in ~3.8s across 30 parallel Flash calls, 0 failures, ~4M tok/min sustained.
// ─────────────────────────────────────────────────────────────────────────────

export interface DescribeItem { mediaId: string; file: string }
export interface DescribeOptions {
  apiKey: string;
  model?: string;
  mediaDir: string;
  batchSize?: number;      // photos per request (8 ≈ same wall clock as 4, fewer requests)
  cell?: number;           // px sent per photo
  endpoint?: string;
  fetchImpl?: typeof fetch;
}

const DEFAULT_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta";
const TIMEOUT_MS = 60_000;

const SCHEMA = {
  type: "object",
  properties: {
    photos: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "the mediaId exactly as labelled" },
          desc: { type: "string", description: "one concrete line: what is happening + where" },
          people: { type: "integer" },
          kind: { type: "string", enum: ["people", "scene", "food", "document", "screenshot"] },
          celebration: { type: "string", enum: ["cake_candles", "toast", "none"] },
        },
        required: ["id", "desc"],
      },
    },
  },
  required: ["photos"],
} as const;

// Deliberately strict. A loose prompt called cooking and dancing "celebrations", which would poison
// the drop pick — the one thing this pipeline must not get wrong. Measured at 2% hit rate (4/236),
// and those four were the two cake shots plus two real toasts.
const INSTRUCTION = [
  "Describe photos from ONE group trip. For EACH photo return an object keyed by its mediaId.",
  "",
  '"desc" — ONE concrete line (max 12 words): what is happening and where.',
  '  Good: "friends toasting at sunset dinner on villa terrace"',
  '  Bad: "a nice moment" / "people enjoying themselves"',
  '  Name the SETTING (beach, pool, villa, taverna, boat, town street) — it is used to group the trip.',
  '"people" — how many people are visible (0 if none).',
  '"kind" — what the photo IS, so unusable shots never reach the edit:',
  '  "people"     = people are the subject.',
  '  "scene"      = place/landscape/architecture with no real subject people.',
  '  "food"       = the dish/table is the subject.',
  '  "document"   = a printed page, menu, receipt, ticket, sign, wifi/password card, whiteboard —',
  "                 anything whose content is TEXT rather than a moment. Be liberal here.",
  '  "screenshot" = a phone/computer screen capture, map, chat, booking confirmation.',
  '"celebration" — be STRICT and literal:',
  '  "cake_candles" = a cake with LIT candles, or someone blowing candles out. Dark, smoky or',
  "                   blurry night shots STILL COUNT if cake/candles are visible.",
  '  "toast"        = raised glasses in an obvious toast, or visible party decor/confetti.',
  '  "none"         = EVERYTHING else. Cooking, eating, dancing, drinking, beach, boat, sightseeing',
  "                   are NOT celebrations. If unsure, say none. Most photos are none.",
].join("\n");

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

export interface PhotoNote { desc: string; people?: number; kind?: string; celebration?: string }

// A photo whose CONTENT is text can never be a good reel shot, but it describes plausibly — a wifi
// card reads as "printed card with details on a table", which the brief happily selected when it
// could only read the description. Pixels tell you it's junk; text doesn't. So these are barred from
// the index entirely. (Photos sent as real images are unaffected — Pro can judge those itself.)
const UNUSABLE = new Set(["document", "screenshot"]);

export async function describeAll(items: DescribeItem[], opts: DescribeOptions): Promise<Map<string, PhotoNote>> {
  const notes = new Map<string, PhotoNote>();
  if (!opts.apiKey || !items.length) return notes;
  const model = opts.model || "gemini-flash-latest";
  const cell = opts.cell ?? 512;
  const size = opts.batchSize ?? 8;
  const f = opts.fetchImpl ?? fetch;
  const url = `${opts.endpoint ?? DEFAULT_ENDPOINT}/models/${model}:generateContent?key=${opts.apiKey}`;

  const batches: DescribeItem[][] = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));

  const t0 = Date.now();
  let tokens = 0, failed = 0, firstError = "";
  // All batches go at once: measured 30-59 concurrent Flash calls with zero rate limiting.
  await pool(batches, batches.length, async (batch) => {
    const parts: unknown[] = [{ text: INSTRUCTION }];
    for (const m of batch) {
      try {
        const data = (await sharp(readFileSync(join(opts.mediaDir, m.file)), { failOn: "none" }).rotate()
          .resize(cell, cell, { fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 78 }).toBuffer()).toString("base64");
        parts.push({ text: `mediaId: ${m.mediaId}` });
        parts.push({ inlineData: { mimeType: "image/jpeg", data } });
      } catch { /* unreadable file — skip this cell */ }
    }
    try {
      const res = await f(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ role: "user", parts }],
          // Gemini REJECTS thinkingBudget: 0 on the -latest Flash alias with a bare
          // "400 INVALID_ARGUMENT" (verified 2026-08-02: 0 → 400, 1 → 200 with thoughtsTokenCount 0). The
          // minimum accepted value buys the same "don't think, just look" behaviour, so use 1 rather than
          // dropping the field — omitting it entirely turns thinking ON (measured 240 thought tokens and
          // 2.5x the latency), which across 15-40 parallel calls is neither free nor faster.
          generationConfig: { temperature: 0.1, responseMimeType: "application/json", responseSchema: SCHEMA, thinkingConfig: { thinkingBudget: 1 } } }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`Gemini API ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
      const payload = await res.json() as { usageMetadata?: Record<string, number>; candidates?: { content?: { parts?: { text?: string }[] } }[] };
      const u = payload.usageMetadata ?? {};
      tokens += (u.promptTokenCount ?? 0) + (u.candidatesTokenCount ?? 0);
      const txt = (payload.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
      const valid = new Set(batch.map((b) => b.mediaId));
      for (const p of (JSON.parse(txt).photos ?? []) as { id?: string; desc?: string; people?: number; kind?: string; celebration?: string }[]) {
        if (p.id && p.desc && valid.has(p.id)) notes.set(p.id, { desc: p.desc, people: p.people, kind: p.kind, celebration: p.celebration });
      }
    } catch (e) {
      // Best-effort per batch — but SAY WHY once. Silently counting failures hid a total outage:
      // "0/114 photos, 15 failed" with no reason, and the whole index quietly did nothing.
      failed++;
      if (!firstError) firstError = e instanceof Error ? e.message : String(e);
    }
  });
  console.error(`⏱ describe ${notes.size}/${items.length} photos in ${((Date.now() - t0) / 1000).toFixed(1)}s  ${batches.length} parallel ${model} calls, ${failed} failed, ${tokens} tok` +
    (firstError ? `\n   describe failed: ${firstError}` : ""));
  return notes;
}

// The index handed to the brief: every photo the model can name, whether or not it sees the pixels.
export function photoIndex(order: DescribeItem[], notes: Map<string, PhotoNote>, shown: Set<string>): string {
  const lines: string[] = [];
  let barred = 0;
  for (const m of order) {
    const n = notes.get(m.mediaId);
    if (!n) continue;
    if (n.kind && UNUSABLE.has(n.kind)) { barred++; continue; }
    const flags = [n.people ? `${n.people}p` : "", n.celebration && n.celebration !== "none" ? n.celebration : ""].filter(Boolean).join(" ");
    lines.push(`${m.mediaId}${shown.has(m.mediaId) ? "*" : ""}: ${n.desc}${flags ? ` [${flags}]` : ""}`);
  }
  if (barred) console.error(`photo index: ${lines.length} selectable, ${barred} barred as document/screenshot`);
  return lines.join("\n");
}
