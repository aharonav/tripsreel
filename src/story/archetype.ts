// ─────────────────────────────────────────────────────────────────────────────
// Archetype classification — L1 of the edit grammar (docs/edit-grammar.md §3). Picks the
// emotional ARC for a film from compact signals about the trip. Gemini when a key is present
// (it sees the story shape), a deterministic heuristic otherwise — same interface, same moat
// boundary as the brief providers (the vendor name never leaks past here).
// ─────────────────────────────────────────────────────────────────────────────
import { Archetype, Ordering, OpenPattern, EndPattern } from "./grammar";

export interface ClassifySignals {
  destination?: string;
  tripDays: number;        // span of the trip in days
  peopleCount: number;     // distinct people from face analysis (0 = unknown)
  mediaCount: number;      // kept media
  hasBirthday: boolean;    // birthday/celebration keyword in captions/motifs
  hasClearPeak: boolean;   // a single dominant emotional peak (an isDrop moment)
  captionCount: number;
  sampleCaptions?: string[];
  motifs?: string[];
}

export interface ArchetypeClassification {
  archetype: Archetype;
  ordering?: Ordering;
  open?: OpenPattern;
  end?: EndPattern;
  confidence: number;
  reason?: string;
}

export interface ArchetypeClassifier {
  readonly name: string;
  classify(signals: ClassifySignals): Promise<ArchetypeClassification>;
}

const ARCHETYPES: Archetype[] = ["travel", "celebration", "crew", "mood", "diary", "review"];
const orderingFor = (a: Archetype): Ordering =>
  a === "crew" || a === "mood" || a === "review" ? "thematic" : "chronological";

// Deterministic fallback — golden-testable, offline. Mirrors the doc's "choose when" column.
export class HeuristicArchetypeClassifier implements ArchetypeClassifier {
  readonly name = "heuristic";
  async classify(s: ClassifySignals): Promise<ArchetypeClassification> {
    let a: Archetype;
    if (s.hasBirthday) a = "celebration";
    else if (s.tripDays >= 14) a = "review";
    else if (s.tripDays >= 2 && !!s.destination) a = "travel";
    else if (s.peopleCount >= 8 && s.captionCount < s.mediaCount * 0.2) a = "crew";
    else if (s.tripDays <= 1 && s.hasClearPeak) a = "celebration";
    else if (s.captionCount < 3 && !s.destination) a = "mood";
    else a = "diary";
    return { archetype: a, ordering: orderingFor(a), confidence: 0.6, reason: "heuristic signals" };
  }
}

// Gemini classifier — a single compact text call (no images; the brief provider already did the
// multimodal pass). Falls back to the heuristic on any error via classifyArchetype().
export class GeminiArchetypeClassifier implements ArchetypeClassifier {
  readonly name = "gemini";
  constructor(private opts: { apiKey: string; model: string; endpoint?: string; fetchImpl?: typeof fetch }) {}

  async classify(s: ClassifySignals): Promise<ArchetypeClassification> {
    const f = this.opts.fetchImpl ?? fetch;
    const base = this.opts.endpoint ?? "https://generativelanguage.googleapis.com/v1beta";
    const url = `${base}/models/${this.opts.model}:generateContent?key=${this.opts.apiKey}`;
    const prompt = `You are an expert video editor choosing the EMOTIONAL ARC for a memory film built from a group trip's photos + chat. Pick exactly one archetype:
- travel: multi-day trip — arrival → explore → peak → farewell
- celebration: one bounded event (birthday/party) — gather → build → the-moment → afterglow
- crew: people-forward; the friends/relationships are the story
- mood: aesthetic/vibe edit, weak timeline
- diary: sprawling, no single peak; chronological chapters
- review: long span, "greatest hits" countdown

Signals — destination=${s.destination ?? "none"}; tripDays=${s.tripDays}; people=${s.peopleCount}; media=${s.mediaCount}; birthday=${s.hasBirthday}; clearPeak=${s.hasClearPeak}; captions=${s.captionCount}.
Sample captions: ${(s.sampleCaptions ?? []).slice(0, 8).join(" | ") || "none"}
Motifs: ${(s.motifs ?? []).join(", ") || "none"}

Reply ONLY compact JSON: {"archetype":"...","ordering":"chronological|thematic|hybrid","confidence":0..1,"reason":"short"}`;
    const body = {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2, responseMimeType: "application/json" },
    };
    const res = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`gemini archetype ${res.status}`);
    const json = await res.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text ?? "{}";
    const parsed = JSON.parse(text) as Partial<ArchetypeClassification>;
    const archetype = ARCHETYPES.includes(parsed.archetype as Archetype) ? parsed.archetype as Archetype : "diary";
    const ordering = (["chronological", "thematic", "hybrid"] as Ordering[]).includes(parsed.ordering as Ordering)
      ? parsed.ordering as Ordering : orderingFor(archetype);
    return { archetype, ordering, confidence: Number(parsed.confidence ?? 0.7), reason: parsed.reason };
  }
}

// Pick Gemini if a key is configured (with heuristic fallback on failure), else the heuristic.
export async function classifyArchetype(signals: ClassifySignals): Promise<ArchetypeClassification> {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  const model = process.env.GEMINI_MODEL || "gemini-pro-latest";
  if (key) {
    try {
      return await new GeminiArchetypeClassifier({ apiKey: key, model }).classify(signals);
    } catch (e) {
      console.error(`archetype: gemini failed (${e instanceof Error ? e.message : e}); using heuristic`);
    }
  }
  return new HeuristicArchetypeClassifier().classify(signals);
}
