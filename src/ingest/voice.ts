import { execFile } from "node:child_process";
import { promisify } from "node:util";

// Voice classification seam — decides whether a clip's audio is "worth featuring" as
// nat-sound. The loudness+duration heuristic in extract.ts is a cheap pre-filter; this lets
// a real classifier confirm (singing/cheering/toast/laughter vs wind/noise/silence). The
// swappable boundary mirrors the LLM/Brief providers; default = no classifier (loudness only).

const exec = promisify(execFile);

export interface VoiceClip { path: string; mime: string; durationSec?: number; meanDb?: number; }

export interface VoiceClassifier {
  readonly name: string;
  classify(clip: VoiceClip): Promise<boolean>;
}

// Parse the model's JSON verdict ({ "worth": true|false }), tolerating ```json fences.
export function parseVoiceVerdict(payload: unknown): boolean {
  const p = payload as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  const text = (p.candidates?.[0]?.content?.parts ?? []).map((x) => x.text ?? "").join("").trim();
  if (!text) return false;
  try {
    const json = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    return !!JSON.parse(json).worth;
  } catch {
    return /\b(yes|true|worth)\b/i.test(text) && !/^\s*no\b/i.test(text);
  }
}

export interface GeminiVoiceOptions {
  apiKey: string;
  model: string;
  endpoint?: string;
  snippetSec?: number;       // how much audio to send (default 20s)
  fetchImpl?: typeof fetch;
}

// Confirms voice-worthiness by sending a short, compressed audio snippet (ffmpeg → mono ogg)
// to Gemini. Used only on clips that already passed the loudness pre-filter, so calls are
// bounded. Falls back to "true" (trust the pre-filter) if the snippet can't be extracted.
export class GeminiVoiceClassifier implements VoiceClassifier {
  readonly name = "gemini-voice";
  constructor(private opts: GeminiVoiceOptions) {}

  private async snippet(path: string): Promise<string | null> {
    try {
      const { stdout } = await exec("ffmpeg", [
        "-nostdin", "-hide_banner", "-i", path,
        "-t", String(this.opts.snippetSec ?? 20), "-ac", "1", "-ar", "16000",
        "-f", "ogg", "pipe:1",
      ], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
      return (stdout as Buffer).toString("base64");
    } catch {
      return null;
    }
  }

  async classify(clip: VoiceClip): Promise<boolean> {
    const data = await this.snippet(clip.path);
    if (!data) return true; // can't extract → defer to the loudness pre-filter
    const o = this.opts;
    const body = {
      systemInstruction: { parts: [{ text:
        "You judge whether a short audio clip from a trip is worth featuring in a memory " +
        "film's soundtrack — singing, cheering, a toast, laughter, or meaningful speech are " +
        "worth it; wind, traffic, silence, or unintelligible noise are not." }] },
      contents: [{ role: "user", parts: [
        { text: 'Is this clip worth featuring? Reply JSON {"worth": true|false}.' },
        { inlineData: { mimeType: "audio/ogg", data } },
      ] }],
      generationConfig: { responseMimeType: "application/json", temperature: 0 },
    };
    const url = `${o.endpoint ?? "https://generativelanguage.googleapis.com/v1beta"}/models/${o.model}:generateContent?key=${o.apiKey}`;
    const res = await (o.fetchImpl ?? fetch)(url, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!res.ok) return true; // API hiccup → don't lose the clip; trust the pre-filter
    return parseVoiceVerdict(await res.json());
  }
}
