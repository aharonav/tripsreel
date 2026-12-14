import { readFileSync } from "node:fs";
import sharp from "sharp";
import { join } from "node:path";
import { Timeline, MediaItem, includedMedia } from "../../ingest/timeline";
import { StoryBrief, loadStoryBrief } from "../../story/brief";
import { BriefProvider, BriefSignals } from "../provider";

// GeminiBriefProvider — a real multimodal Story Intelligence adapter (the §3 hypothesis:
// a vision model that SEES the photos may pick a better story than the offline heuristic).
// Drop-in behind the BriefProvider boundary; the provider name never leaks past it.
//
// Calls the Gemini REST API directly (no SDK dependency, stable wire format): it sends the
// chat transcript + the trip photos (each labelled with its mediaId) and asks for a
// StoryBrief as JSON. Pure helpers (selection, prompt, parse) are unit-tested without
// network; `generate()` accepts an injectable `fetchImpl` so the full path is testable too.

export interface GeminiOptions {
  apiKey: string;
  model: string;            // exact Gemini model id (config — set GEMINI_MODEL to the one you want)
  mediaDir: string;         // directory holding the timeline's media files (by MediaItem.file)
  maxImages?: number;       // cap on photos sent (cost + request size); default 60
  fallbackModel?: string;   // retried if the primary model fails (e.g. Pro → Flash) before heuristic
  thinkingBudget?: number;  // Gemini thinking token budget (tune speed↔quality); undefined = model default
  collage?: boolean;        // send ALL photos as one labelled contact sheet instead of maxImages singles
  collageCell?: number;     // px per collage cell (default 256)
  endpoint?: string;        // base URL override (default Google GenAI v1beta)
  fetchImpl?: typeof fetch; // injectable for tests
}

const DEFAULT_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_MAX_IMAGES = 40;   // cap request size/latency — big multimodal briefs are slow
// A healthy brief on a 250-photo trip measures 26–29s (see the ⏱ brief log). 90s was so generous
// that a HUNG Pro call burned 90s before failing over, then Flash spent its own budget — that's the
// ~185s plan that reads as "stuck at 50%". 60s keeps >2x headroom over a real brief while catching a
// hang in a third of the time, so the worst case is ~90s instead of ~185s.
const BRIEF_TIMEOUT_MS = 60_000;

// Structured-output schema (Gemini responseSchema) — forces the model to emit valid JSON matching
// the StoryBrief, so it can't return malformed JSON. Mirrors src/story/brief.ts (key fields).
const BRIEF_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    trip: {
      type: "OBJECT",
      properties: {
        destination: { type: "STRING" }, group: { type: "STRING" }, vibe: { type: "STRING" },
        window: { type: "OBJECT", properties: { start: { type: "STRING" }, end: { type: "STRING" } }, required: ["start", "end"] },
        atmosphere_match: { type: "OBJECT", properties: { music_feel: { type: "STRING" }, bpm: { type: "NUMBER" } } },
      },
      required: ["destination", "group", "vibe", "window"],
    },
    places: { type: "ARRAY", items: { type: "OBJECT", properties: { name: { type: "STRING" }, media: { type: "ARRAY", items: { type: "STRING" } } }, required: ["name", "media"] } },
    events: { type: "ARRAY", items: { type: "OBJECT", properties: {
      name: { type: "STRING" }, type: { type: "STRING", enum: ["emotional_peak", "motif", "moment"] },
      media: { type: "ARRAY", items: { type: "STRING" } }, evidence: { type: "ARRAY", items: { type: "STRING" } },
      place_on: { type: "STRING", enum: ["drop", "peak", "send_off"] },
      audio: { type: "OBJECT", properties: { mediaId: { type: "STRING" }, reason: { type: "STRING" } } },
    }, required: ["name", "type", "media"] } },
    crowd_favorites: { type: "ARRAY", items: { type: "OBJECT", properties: {
      media: { type: "STRING" }, reactions: { type: "NUMBER" }, must_include: { type: "BOOLEAN" }, note: { type: "STRING" },
    }, required: ["media", "reactions"] } },
    motifs_jokes: { type: "ARRAY", items: { type: "STRING" } },
    captions: { type: "ARRAY", items: { type: "OBJECT", properties: {
      media: { type: "STRING" }, text: { type: "STRING" }, sender: { type: "STRING" }, time: { type: "STRING" },
      reacted_to: { type: "BOOLEAN" }, event: { type: "STRING" },
      role: { type: "STRING", enum: ["drop", "peak", "send_off"] },
      matchedBy: { type: "STRING", enum: ["proximity", "sender", "reply", "manual"] },
    }, required: ["media", "text"] } },
    arc: { type: "ARRAY", items: { type: "STRING" } },
    notes_for_advanced_ui: { type: "STRING" },
  },
  required: ["trip", "places", "events", "crowd_favorites", "captions"],
};

const MIME: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png",
  webp: "image/webp", heic: "image/heic", heif: "image/heif", gif: "image/gif",
};

// The StoryBrief contract, described for the model. Kept in sync with src/story/brief.ts.
const SCHEMA_DOC = `Return ONLY a JSON object (no markdown, no prose) with this shape:
{
  "trip": { "destination": string, "group": string,
            "window": { "start": "YYYY-MM-DD", "end": "YYYY-MM-DD" },
            "vibe": string, "atmosphere_match": { "music_feel": string, "bpm": number } },
  "media": [ { "id": string, "type": "image"|"video"|"audio", "voice_worth_sounding"?: boolean } ],
  "places": [ { "name": string, "media": [mediaId, ...] } ],   // itinerary order
  "events": [ { "name": string, "type": "emotional_peak"|"motif"|"moment",
                "media": [mediaId, ...], "place_on"?: "drop"|"peak"|"send_off",
                "audio"?: { "reason": string } } ],            // the climax → place_on:"drop"
  "crowd_favorites": [ { "media": mediaId, "reactions": number, "must_include"?: boolean } ],
  "captions": [ { "media": mediaId, "text": string, "sender"?: string,
                  "reacted_to"?: boolean, "role"?: "send_off", "matchedBy"?: "proximity"|"sender" } ],
  "motifs_jokes"?: [string]
}
Reference photos by the exact mediaId labels shown next to each image. Choose the trip
window (drop pre-trip planning + the post-trip tail), the itinerary spine, the emotional
peak (place it on the drop), the crowd favourites, and real chat lines as captions.`;

// ── pure helpers (unit-tested without network) ──────────────────────────────────

// Pick which photos to send so the model can find the real top moments. Pure reply-count
// would over-sample one chatty day and MISS others (e.g. the birthday). So we blend: half
// the budget = the most-reacted highlights, the rest = an even chronological spread across
// the whole trip — guaranteeing every day (and its peak) is in frame. Sent in trip order.
export function selectCandidateImages(timeline: Timeline, signals: BriefSignals, maxImages: number): MediaItem[] {
  const images = includedMedia(timeline).filter((m) => m.type === "image" && m.timestamp);
  const byTime = (a: MediaItem, b: MediaItem) => a.timestamp!.localeCompare(b.timestamp!);
  if (images.length <= maxImages) return [...images].sort(byTime);

  const reacted = [...images].sort((a, b) => (signals.replyCounts.get(b.id) ?? 0) - (signals.replyCounts.get(a.id) ?? 0));
  const picked = new Set(reacted.slice(0, Math.floor(maxImages * 0.5)).map((m) => m.id));
  const chrono = [...images].sort(byTime);
  const step = chrono.length / Math.max(1, maxImages - picked.size);
  for (let k = 0; picked.size < maxImages && k < chrono.length; k += Math.max(1, step)) {
    picked.add(chrono[Math.floor(k)].id);
  }
  return chrono.filter((m) => picked.has(m.id));
}

export function chatTranscript(timeline: Timeline, maxChars = 12000): string {
  const lines = timeline.messages
    .filter((m) => m.text.trim())
    .map((m) => {
      const t = (m.timestamp || "").slice(0, 16).replace("T", " ");
      const reply = m.repliesToMediaId ? ` [re: ${m.repliesToMediaId}]` : "";
      return `${t} ${m.sender}: ${m.text}${reply}`;
    });
  const text = lines.join("\n");
  return text.length > maxChars ? text.slice(0, maxChars) + "\n…(truncated)" : text;
}

export function systemInstruction(): string {
  return "You are the Story Intelligence module of a memory-film editor. You read a friend " +
    "group's exported trip chat and their photos and return a structured StoryBrief that a " +
    "deterministic engine compiles into the edit. Be a creative director: find the real story, " +
    "the running jokes, and the most-loved moments. " +
    "CRUCIAL: identify the single emotional PEAK of the trip and mark it place_on:\"drop\" — " +
    "this is the one moment the whole edit builds to. The peak is usually a celebration " +
    "(a birthday, a milestone, a toast), a big group-together moment, or the most-reacted " +
    "event in the chat — NOT just a pretty landscape. Use the chat's reactions and excitement " +
    "to judge what mattered most to THIS group. Also surface the few genuine highlights. " +
    "If a PHOTO INDEX is provided, it lists EVERY photo of the trip — build places[] from the whole " +
    "index so the journey covers the entire trip, not only the photos shown as images. Prefer a " +
    "shown (*) photo when two are interchangeable, since you can judge its quality; use index-only " +
    "photos to cover places and days the shown sample misses. " +
    SCHEMA_DOC;
}

function mimeFor(file: string): string {
  const ext = file.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  return MIME[ext] ?? "image/jpeg";
}

// Build the multimodal `parts` array: transcript + media catalog, then each photo preceded
// by its mediaId label so the model can reference it. Unreadable files are skipped.
export async function buildUserParts(
  timeline: Timeline, signals: BriefSignals, candidates: MediaItem[], mediaDir: string,
  readFile: (p: string) => Buffer = readFileSync,
): Promise<unknown[]> {
  const parts: unknown[] = [];
  // The photo INDEX (when present) lists every eligible photo, not just the ones sent as images —
  // so the journey can span the whole trip instead of only the sample that fit in the image budget.
  // Ids marked * are also shown below as real pixels; the rest exist only as their description.
  const index = signals.photoIndex
    ? `\n\nPHOTO INDEX — every photo in this trip (id: description). Ids marked * are ALSO shown as ` +
      `images below; the others you can still select by id, using their description.\n${signals.photoIndex}`
    : "";
  parts.push({ text:
    `TRIP CHAT (${timeline.chatName ?? "group"}):\n${chatTranscript(timeline)}${index}\n\n` +
    `PHOTOS FOLLOW. Each is labelled with its mediaId; use those ids in your JSON.` });
  for (const m of candidates) {
    try {
      const raw = readFile(join(mediaDir, m.file));
      // Downscale to 768px (Gemini's native tile size) + auto-orient before sending: full-res
      // photos are needlessly large — this ~halves the token cost and makes the request far
      // smaller/faster/more reliable, with no effect on the model's selection or the output reel.
      let mimeType = "image/jpeg";
      let data: string;
      try {
        data = (await sharp(raw, { failOn: "none" }).rotate()
          .resize(768, 768, { fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 80 }).toBuffer()).toString("base64");
      } catch {
        data = raw.toString("base64"); mimeType = mimeFor(m.file);   // fallback (unreadable/test bytes)
      }
      const meta = `mediaId: ${m.id}` + (m.sender ? ` | ${m.sender}` : "") +
        (m.timestamp ? ` | ${m.timestamp.slice(0, 16).replace("T", " ")}` : "") +
        (signals.replyCounts.get(m.id) ? ` | reactions: ${signals.replyCounts.get(m.id)}` : "");
      parts.push({ text: `【${meta}】` });
      parts.push({ inlineData: { mimeType, data } });
    } catch {
      // file missing/unreadable — skip this image, keep going
    }
  }
  return parts;
}

// Extract the JSON object from a Gemini response payload, tolerating code fences, surrounding
// prose, and trailing commas — model JSON is occasionally slightly malformed.
export function parseLooseJson(text: string): unknown {
  let s = text.replace(/```(?:json)?/gi, "").trim();
  // Slice to the outermost {...} so any leading/trailing prose is dropped.
  const first = s.indexOf("{"), last = s.lastIndexOf("}");
  if (first >= 0 && last > first) s = s.slice(first, last + 1);
  try { return JSON.parse(s); }
  catch { return JSON.parse(s.replace(/,\s*([}\]])/g, "$1")); }  // strip trailing commas, retry
}

export function parseBriefResponse(payload: unknown): StoryBrief {
  const p = payload as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  const text = (p.candidates?.[0]?.content?.parts ?? [])
    .map((part) => part.text ?? "").join("").trim();
  if (!text) throw new Error("Gemini returned no text content");
  return loadStoryBrief(parseLooseJson(text));
}

// ── provider ────────────────────────────────────────────────────────────────────

export class GeminiBriefProvider implements BriefProvider {
  readonly name = "gemini";
  constructor(private opts: GeminiOptions) {
    if (!opts.apiKey) throw new Error("GeminiBriefProvider requires an apiKey");
    if (!opts.model) throw new Error("GeminiBriefProvider requires a model id");
  }

  async generate(timeline: Timeline, signals: BriefSignals): Promise<StoryBrief> {
    const o = this.opts;
    const candidates = selectCandidateImages(timeline, signals, o.maxImages ?? DEFAULT_MAX_IMAGES);
    const generationConfig: Record<string, unknown> = {
      responseMimeType: "application/json",
      responseSchema: BRIEF_RESPONSE_SCHEMA,
      temperature: 0.4,
    };
    if (o.collage) return await this.generateFromCollage(timeline, generationConfig);
    // Tunable thinking budget: this is mostly perception/extraction (photos+chat → JSON), so the
    // default extended "thinking" (what blew past the timeout on Pro) is overkill. Set via env to
    // find the speed↔quality sweet spot; undefined = the model's default.
    if (o.thinkingBudget != null) generationConfig.thinkingConfig = { thinkingBudget: o.thinkingBudget };
    const body = {
      systemInstruction: { parts: [{ text: systemInstruction() }] },
      contents: [{ role: "user", parts: await buildUserParts(timeline, signals, candidates, o.mediaDir) }],
      generationConfig,
    };
    try {
      return await this.callModel(o.model, body);
    } catch (e) {
      // On any failure (error OR timeout) try the lighter sibling (Flash) — with a minimal thinking
      // budget it's fast and usually completes where Pro didn't; heuristic is the last resort.
      if (o.fallbackModel && o.fallbackModel !== o.model) {
        console.error(`gemini ${o.model} failed (${(e as Error)?.message ?? e}) — retrying ${o.fallbackModel}`);
        return await this.callModel(o.fallbackModel, body);
      }
      throw e;
    }
  }

  // COLLAGE MODE — one labelled contact sheet of EVERY trip photo instead of a 64-photo sample.
  // Same system instruction, same response schema; only how the photos are presented changes. The
  // model answers in mediaIds read off the cell labels, so nothing downstream needs to know.
  private async generateFromCollage(timeline: Timeline, generationConfig: Record<string, unknown>): Promise<StoryBrief> {
    const o = this.opts;
    const { buildCollage, collageInstruction } = await import("../collage");
    const images = includedMedia(timeline)
      .filter((m) => m.type === "image" && m.timestamp)
      .sort((a, b) => a.timestamp!.localeCompare(b.timestamp!));
    // Inline requests cap out around 20MB; 400 cells at 256px stays far under it.
    const sheet = await buildCollage(images.map((m) => ({ id: m.id, file: m.file })), {
      mediaDir: o.mediaDir, cell: o.collageCell ?? 256, maxCells: 400,
    });
    if (!sheet.ids.length) throw new Error("collage: no readable images");
    console.error(`⏱ collage ${sheet.ids.length} photos → ${sheet.cols}x${sheet.rows} sheet, ${(sheet.jpeg.length / 1e6).toFixed(1)}MB`);
    const body = {
      systemInstruction: { parts: [{ text: systemInstruction() + collageInstruction(sheet.ids.length) }] },
      contents: [{ role: "user", parts: [
        { text: `TRIP CHAT (${timeline.messages.length} messages):\n${chatTranscript(timeline)}` },
        { inlineData: { mimeType: "image/jpeg", data: sheet.jpeg.toString("base64") } },
      ] }],
      generationConfig,
    };
    try {
      return await this.callModel(o.model, body);
    } catch (e) {
      if (o.fallbackModel && o.fallbackModel !== o.model) {
        console.error(`gemini ${o.model} collage failed (${(e as Error)?.message ?? e}) — retrying ${o.fallbackModel}`);
        return await this.callModel(o.fallbackModel, body);
      }
      throw e;
    }
  }

  private async callModel(model: string, body: unknown): Promise<StoryBrief> {
    const o = this.opts;
    const f = o.fetchImpl ?? fetch;
    const url = `${o.endpoint ?? DEFAULT_ENDPOINT}/models/${model}:generateContent?key=${o.apiKey}`;
    // Hard timeout so a slow/unreachable model can't hang the whole re-plan for minutes — on
    // timeout this throws, letting us try the fallback model / heuristic fast.
    const t = Date.now();
    const res = await f(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(BRIEF_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Gemini API ${res.status}: ${await res.text().catch(() => "")}`);
    const payload = await res.json();
    // Token accounting — the brief is the pipeline's long pole, and the only way to know WHY a run
    // was slow (big upload? deep thinking? long output?) is to see the split. Cheap to log, and it
    // turns "Gemini took 50s" into a diagnosable number.
    const u = (payload as { usageMetadata?: Record<string, number> })?.usageMetadata ?? {};
    console.error(`⏱ brief ${model} +${((Date.now() - t) / 1000).toFixed(1)}s  in=${u.promptTokenCount ?? "?"} think=${u.thoughtsTokenCount ?? 0} out=${u.candidatesTokenCount ?? "?"}`);
    return parseBriefResponse(payload);
  }
}
