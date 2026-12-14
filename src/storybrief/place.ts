// WHERE DOES AN ADDED PHOTO BELONG?
//
// A photo added from the camera roll has no capture time — WhatsApp and Google Photos both strip
// EXIF — so ingest clamps it to the end of the trip. Measured on a real reel: all 13 uploads got
// stamped one second apart at the trip's last moment and played as shots 26–34, a clump at the
// tail. The user's verdict: "the repositioning is very hard after upload".
//
// Manual placement exists (tap the photo, tap the shot it follows) but asking someone to find one
// anchor among 124 tiles is work, not editing. So ask the model instead: here is a photo with no
// time, and here is the trip — which moment is this from? Answer with a photo it sits next to.
//
// Deliberately cheap and coarse-but-right: the trip is sampled (a handful of images per day, not
// all 264), because the useful question is "which afternoon was this?" — once the day is right,
// chronology inside the day is close enough that nobody notices. Everything is keyed by FILE NAME,
// the only identifier that survives a re-plan.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

export interface PlaceItem { file: string; timestamp?: string }
export interface PlaceOptions {
  apiKey: string;
  mediaDir: string;
  model?: string;
  /** How many trip photos to show as candidates. More = finer placement, more tokens. */
  sample?: number;
  endpoint?: string;
  fetchImpl?: typeof fetch;
}

const DEFAULT_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta";
const TIMEOUT_MS = 90_000;
const SAMPLE = 24;
const MAX_ADDED = 20;      // beyond this the request gets slow and the model gets sloppy

const SCHEMA = {
  type: "object",
  properties: {
    placements: {
      type: "array",
      items: {
        type: "object",
        properties: {
          added: { type: "string", description: "the label of the undated photo, exactly as given" },
          anchor: { type: "string", description: "the label of the trip photo it belongs beside" },
        },
        required: ["added", "anchor"],
      },
    },
  },
  required: ["placements"],
} as const;

export function systemInstruction(): string {
  return [
    "You are placing photos back into the timeline of a group trip.",
    "",
    "First you see the TRIP: photos in order, each labelled T1, T2, … with the day it was taken.",
    "Then you see UNDATED photos, labelled A1, A2, … — someone added these from their camera roll",
    "and the capture time was lost.",
    "",
    "For each undated photo, name the TRIP photo it belongs beside — the same place, the same part",
    "of the day, the same people doing the same thing.",
    "",
    "RULES",
    "1. Match on what you can SEE: the location, the light, the clothes people are wearing, the",
    "   activity. Clothes are the strongest signal a group trip gives you — people wear the same",
    "   outfit all day and a different one the next day.",
    "2. Prefer being on the right DAY over being on the exact minute. A photo one shot early on the",
    "   correct afternoon is right; the correct pose on the wrong day is wrong.",
    "3. If a photo genuinely doesn't match anything — a screenshot, a document, something from",
    "   another trip — OMIT it. It will simply go at the end, which is honest.",
    "4. Never invent a label. Use only the T-labels you were shown.",
  ].join("\n");
}

/** One image part, downscaled — placement only needs the gist, not the pixels. */
async function imagePart(mediaDir: string, file: string) {
  const data = (await sharp(readFileSync(join(mediaDir, file)), { failOn: "none" })
    .rotate().resize({ width: 384, height: 384, fit: "inside" }).jpeg({ quality: 72 }).toBuffer()).toString("base64");
  return { inlineData: { mimeType: "image/jpeg", data } };
}

/** Spread N picks evenly across the trip so every day is represented. */
export function sampleTrip(trip: PlaceItem[], n: number): PlaceItem[] {
  const dated = trip.filter((t) => t.timestamp).sort((a, b) => a.timestamp!.localeCompare(b.timestamp!));
  if (dated.length <= n) return dated;
  // At least one per day, then fill the rest evenly — a one-photo day must not vanish from the
  // candidate list, or nothing added that day can ever be placed there.
  const byDay = new Map<string, PlaceItem[]>();
  for (const t of dated) {
    const d = t.timestamp!.slice(0, 10);
    (byDay.get(d) ?? byDay.set(d, []).get(d)!).push(t);
  }
  const out: PlaceItem[] = [];
  for (const items of byDay.values()) out.push(items[Math.floor(items.length / 2)]);
  const step = Math.max(1, Math.floor(dated.length / Math.max(1, n - out.length)));
  for (let i = 0; i < dated.length && out.length < n; i += step) {
    if (!out.some((o) => o.file === dated[i].file)) out.push(dated[i]);
  }
  return out.sort((a, b) => a.timestamp!.localeCompare(b.timestamp!));
}

/**
 * added file → the trip file it should sit beside. Photos the model can't place are simply absent
 * (the caller leaves them at the end of the trip). Never throws into the pipeline: a failure here
 * means "no opinion", never a broken plan.
 */
export async function placeAddedPhotos(
  added: PlaceItem[], trip: PlaceItem[], opts: PlaceOptions,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const f = opts.fetchImpl ?? fetch;
  const model = opts.model || "gemini-flash-latest";
  if (!opts.apiKey || !added.length || !trip.length) return out;

  const candidates = sampleTrip(trip, opts.sample ?? SAMPLE);
  const targets = added.slice(0, MAX_ADDED);
  if (!candidates.length) return out;

  // One unreadable file must not sink the pass — sources get purged on a retention sweep, and a
  // trip missing a few candidates still places fine. Skip the cell, keep the rest.
  const parts: unknown[] = [{ text: systemInstruction() }, { text: "THE TRIP:" }];
  const label = new Map<string, string>();
  let shown = 0;
  for (let i = 0; i < candidates.length; i++) {
    const t = `T${i + 1}`;
    try {
      const img = await imagePart(opts.mediaDir, candidates[i].file);
      parts.push({ text: `${t} — ${candidates[i].timestamp?.slice(0, 10) ?? "?"}` }, img);
      label.set(t, candidates[i].file);
      shown++;
    } catch { /* not on disk — not a candidate */ }
  }
  if (!shown) { console.error("placement: no trip photos readable — skipping"); return out; }
  parts.push({ text: "UNDATED PHOTOS — place each one:" });
  let asked = 0;
  for (let i = 0; i < targets.length; i++) {
    const a = `A${i + 1}`;
    try {
      const img = await imagePart(opts.mediaDir, targets[i].file);
      parts.push({ text: a }, img);
      label.set(a, targets[i].file);
      asked++;
    } catch { /* the upload isn't here — leave it at the end of the trip */ }
  }
  if (!asked) { console.error("placement: none of the added photos are readable — skipping"); return out; }

  try {
    const res = await f(`${opts.endpoint ?? DEFAULT_ENDPOINT}/models/${model}:generateContent?key=${opts.apiKey}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: {
          temperature: 0.1, responseMimeType: "application/json", responseSchema: SCHEMA,
          // See describe.ts: 0 is rejected by this alias, 1 behaves as "don't think".
          thinkingConfig: { thinkingBudget: 1 },
        },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Gemini API ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
    const payload = await res.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const txt = (payload.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
    for (const p of (JSON.parse(txt).placements ?? []) as { added?: string; anchor?: string }[]) {
      const a = label.get((p.added ?? "").trim()), t = label.get((p.anchor ?? "").trim());
      if (a && t) out.set(a, t);
    }
  } catch (e) {
    console.error(`placement: skipped (${e instanceof Error ? e.message : e}) — added photos stay at the end`);
    return new Map();
  }
  return out;
}
