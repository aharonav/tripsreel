import { readFileSync } from "node:fs";
import sharp from "sharp";
import { join } from "node:path";
import { Timeline, Message } from "../ingest/timeline";
import { parseLooseJson } from "./providers/gemini";

// ─────────────────────────────────────────────────────────────────────────────
// CAPTION MATCHING — the "story" pass.
//
// The ingest pairs a message to a photo by TIME PROXIMITY, which is honest but dumb: whatever
// message happened to be sent near a photo gets stamped on it. That's how "we just followed the
// pin on Google Maps" ended up captioning a woman lounging by a pool.
//
// This phase shows Gemini each CHOSEN shot alongside the messages sent around it and asks which
// message — if any — actually belongs on that picture.
//
// The model SELECTS, it never WRITES: it answers with a message NUMBER and we resolve the verbatim
// text ourselves. So captions stay in the group's own language (Hebrew, Arabic, …), and nothing is
// invented, translated or paraphrased. It may also answer "nothing fits" by omitting the photo —
// silence beats a wrong caption.
// ─────────────────────────────────────────────────────────────────────────────

export interface CaptionMatchOptions {
  apiKey: string;
  model: string;
  mediaDir: string;
  fallbackModel?: string;
  thinkingBudget?: number;
  windowMinutes?: number;        // consider messages sent within ±N minutes of the shot
  maxCandidatesPerShot?: number; // cap the per-shot message list (tokens)
  endpoint?: string;
  fetchImpl?: typeof fetch;
}

export interface Shot { mediaId: string; file: string; timestamp?: string }
export interface MatchedCaption { text: string; sender?: string }

const DEFAULT_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta";
const TIMEOUT_MS = 90_000;
const WINDOW_MIN = 90;
const MAX_CANDIDATES = 8;

const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    matches: {
      type: "array",
      items: {
        type: "object",
        properties: {
          media: { type: "string", description: "the mediaId of the photo" },
          message: { type: "integer", description: "the number of the chat message that belongs on it" },
        },
        required: ["media", "message"],
      },
    },
  },
  required: ["matches"],
} as const;

export function systemInstruction(): string {
  return [
    "You are the story editor of a group-trip highlight reel.",
    "",
    "You will see the photos that made the final cut. Before each photo is a numbered list of chat",
    "messages the group sent around the time that photo was shared.",
    "",
    "For each photo, decide which ONE message — if any — genuinely belongs on it as a caption: a line",
    "a viewer would read while looking at THAT picture and think “yes, that's about this moment”.",
    "",
    "RULES",
    "1. SELECT, never write. Answer with the message's number. Never invent, translate, edit,",
    "   summarise or combine text. The caption is the group's own words, exactly as they wrote them.",
    "2. A message belongs only if it clearly relates to what is VISIBLE in the photo — the people in",
    "   it, the place, the activity, or an unmistakable reaction to that exact shot.",
    "3. REJECT logistics and chatter, even when it was sent seconds after the photo: directions and",
    "   navigation, “where are you”, meeting times, bookings, prices, links, “who's driving”,",
    "   “send me the pictures”. These are the most common wrong captions — be ruthless.",
    "4. SILENCE BEATS A WRONG CAPTION. If nothing genuinely fits a photo, OMIT that photo from your",
    "   answer entirely. It is completely normal for most photos to carry no caption.",
    "5. Never use the same message on two photos.",
    "6. Think about the reel as a whole: the captions you do choose should read, in order, like the",
    "   group narrating their own trip — arrival, the highs, the goodbye.",
  ].join("\n");
}

// Messages that can never be a good caption — pure logistics/noise. A cheap pre-filter so the model
// spends its attention on plausible lines (it still rejects logistics that slip through).
const JUNK = /^(https?:\/\/|www\.)|<media omitted>|<המדיה לא נכללה>|‎?image omitted|video omitted|sticker omitted|audio omitted|document omitted|this message was deleted|joined using|added|left$|removed/i;

function usableMessages(timeline: Timeline): Message[] {
  return timeline.messages.filter((m) => {
    const text = (m.text ?? "").trim();
    if (!text || text.length > 240) return false;      // empty, or a wall of text nobody reads on a reel
    if (JUNK.test(text)) return false;
    if (m.attachesMediaId) return false;               // the "sent a photo" line itself, not a comment
    return true;
  });
}

// HAND-PICKED MESSAGES. A photos reel can carry a few of the group's messages PASTED by the user
// (PUT /jobs/{id}/chat) — a handful they chose to see in the reel, not a whole chat to mine. Two
// things change for them: (1) the 90-minute window goes — photos saved out of WhatsApp have their
// capture time stripped, so almost no photo had a message "near" it and 11 of 12 pasted messages
// were never even offered; (2) the model is told they were chosen on purpose. A whole export has
// hundreds of messages, so a small set is a reliable tell.
export const HANDPICKED_MAX = 40;
export function isHandpicked(timeline: Timeline): boolean {
  const n = usableMessages(timeline).length;
  return n > 0 && n <= HANDPICKED_MAX;
}

export function candidateMessages(
  timeline: Timeline, shot: Shot, windowMinutes: number, max: number,
): Message[] {
  const t = shot.timestamp ? Date.parse(shot.timestamp) : NaN;
  const usable = usableMessages(timeline);
  if (usable.length && usable.length <= HANDPICKED_MAX) {
    // Every pasted message is a candidate for every photo — nearest in time first when we know it.
    return Number.isNaN(t) ? usable
      : [...usable].sort((a, b) => Math.abs(Date.parse(a.timestamp) - t) - Math.abs(Date.parse(b.timestamp) - t));
  }
  // The message ingest already paired by proximity is ALWAYS offered — the model's job includes
  // confirming or rejecting it.
  const proximity = usable.filter((m) => m.repliesToMediaId === shot.mediaId);
  if (Number.isNaN(t)) return proximity.slice(0, max);

  const near = usable
    .filter((m) => Math.abs(Date.parse(m.timestamp) - t) <= windowMinutes * 60_000)
    .sort((a, b) => Math.abs(Date.parse(a.timestamp) - t) - Math.abs(Date.parse(b.timestamp) - t));

  const out: Message[] = [];
  for (const m of [...proximity, ...near]) {
    if (out.length >= max) break;
    if (!out.some((x) => x.id === m.id)) out.push(m);
  }
  return out;
}

// A photo with no message around it can't carry a caption — so don't spend an image (tokens +
// latency) asking. Callers use this to size the request AND to know which photos were judged.
export function withCandidates(
  shots: Shot[], timeline: Timeline,
  opts: Pick<CaptionMatchOptions, "windowMinutes" | "maxCandidatesPerShot"> = {},
): Shot[] {
  return shots.filter((s) => candidateMessages(
    timeline, s, opts.windowMinutes ?? WINDOW_MIN, opts.maxCandidatesPerShot ?? MAX_CANDIDATES,
  ).length > 0);
}

// Build the multimodal request: per shot, its numbered candidate lines then the image itself.
// `index` maps the number the model answers with back to the real message (verbatim text).
export async function buildParts(
  shots: Shot[], timeline: Timeline, opts: CaptionMatchOptions,
  readFile: (p: string) => Buffer = readFileSync,
): Promise<{ parts: unknown[]; index: Map<number, Message> }> {
  const parts: unknown[] = [];
  const index = new Map<number, Message>();
  let n = 0;
  parts.push({ text: `TRIP: ${timeline.chatName ?? "group trip"}. ${shots.length} photos. For each, pick the message that belongs on it — or omit it.` });
  if (isHandpicked(timeline)) {
    parts.push({ text: "These messages were HAND-PICKED by the user to appear in this reel. Give each one the photo it fits best (still one message per photo, one photo per message). Omit a message only if it clearly fits none of these photos." });
  }

  for (const shot of shots) {
    const cands = candidateMessages(
      timeline, shot, opts.windowMinutes ?? WINDOW_MIN, opts.maxCandidatesPerShot ?? MAX_CANDIDATES,
    );
    if (!cands.length) continue;                      // nothing to match → don't send the image
    const lines = cands.map((m) => {
      const num = ++n;
      index.set(num, m);
      const when = m.timestamp?.slice(11, 16) ?? "";
      return `  [${num}] ${m.sender}${when ? ` (${when})` : ""}: ${m.text.trim()}`;
    });
    parts.push({ text: `\n━━ PHOTO mediaId: ${shot.mediaId}\nmessages sent around it:\n${lines.join("\n")}` });
    try {
      const raw = readFile(join(opts.mediaDir, shot.file));
      let mimeType = "image/jpeg";
      let data: string;
      try {
        data = (await sharp(raw, { failOn: "none" }).rotate()
          .resize(768, 768, { fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 80 }).toBuffer()).toString("base64");
      } catch {
        data = raw.toString("base64");
      }
      parts.push({ inlineData: { mimeType, data } });
    } catch {
      // unreadable file — the model still sees the mediaId + lines, it just can't see the picture,
      // and (correctly, per rule 4) will tend to omit it.
    }
  }
  return { parts, index };
}

export function parseMatches(
  payload: unknown, index: Map<number, Message>, validMedia: Set<string>,
): Map<string, MatchedCaption> {
  const p = payload as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  const text = (p.candidates?.[0]?.content?.parts ?? []).map((x) => x.text ?? "").join("").trim();
  if (!text) throw new Error("Gemini returned no text content");
  const parsed = parseLooseJson(text) as { matches?: { media?: string; message?: number }[] };

  const out = new Map<string, MatchedCaption>();
  const usedMessages = new Set<number>();
  for (const m of parsed.matches ?? []) {
    if (!m?.media || typeof m.message !== "number") continue;
    if (!validMedia.has(m.media) || out.has(m.media)) continue;   // unknown/duplicate photo
    if (usedMessages.has(m.message)) continue;                    // rule 5: one message, one photo
    const msg = index.get(m.message);
    if (!msg) continue;                                           // hallucinated number → drop
    usedMessages.add(m.message);
    out.set(m.media, { text: msg.text.trim(), sender: msg.sender || undefined });
  }
  return out;
}

// Returns mediaId → the caption that genuinely belongs on it. Photos absent from the map get NO
// caption (deliberately). Throws on API failure — the caller keeps the proximity captions.
export async function matchCaptions(
  shots: Shot[], timeline: Timeline, opts: CaptionMatchOptions,
): Promise<Map<string, MatchedCaption>> {
  if (!opts.apiKey) throw new Error("matchCaptions requires an apiKey");
  if (!shots.length) return new Map();

  const { parts, index } = await buildParts(shots, timeline, opts);
  if (!index.size) return new Map();   // no candidate messages at all — nothing to match

  const generationConfig: Record<string, unknown> = {
    responseMimeType: "application/json",
    responseSchema: RESPONSE_SCHEMA,
    temperature: 0.2,     // this is judgement, not creativity — keep it tight
  };
  if (opts.thinkingBudget != null) generationConfig.thinkingConfig = { thinkingBudget: opts.thinkingBudget };
  const body = {
    systemInstruction: { parts: [{ text: systemInstruction() }] },
    contents: [{ role: "user", parts }],
    generationConfig,
  };
  const valid = new Set(shots.map((s) => s.mediaId));

  const call = async (model: string): Promise<Map<string, MatchedCaption>> => {
    const f = opts.fetchImpl ?? fetch;
    const url = `${opts.endpoint ?? DEFAULT_ENDPOINT}/models/${model}:generateContent?key=${opts.apiKey}`;
    const t = Date.now();
    const res = await f(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Gemini API ${res.status}: ${await res.text().catch(() => "")}`);
    const payload = await res.json();
    const u = (payload as { usageMetadata?: Record<string, number> })?.usageMetadata ?? {};
    console.error(`\u23f1 story-pass ${model} +${((Date.now() - t) / 1000).toFixed(1)}s  in=${u.promptTokenCount ?? "?"} think=${u.thoughtsTokenCount ?? 0} out=${u.candidatesTokenCount ?? "?"}`);
    return parseMatches(payload, index, valid);
  };

  try {
    return await call(opts.model);
  } catch (e) {
    if (opts.fallbackModel && opts.fallbackModel !== opts.model) {
      console.error(`caption match: ${opts.model} failed (${(e as Error)?.message ?? e}) — retrying ${opts.fallbackModel}`);
      return await call(opts.fallbackModel);
    }
    throw e;
  }
}
