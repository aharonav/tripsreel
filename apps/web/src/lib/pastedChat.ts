// Preview of PASTED WhatsApp messages — what the user will hand over, shown before anything is
// sent. Mirrors the engine's parser (src/ingest/parse.ts): WhatsApp puts "[time, date] Sender: text"
// (Android) or "[date, time] Sender: text" (iPhone) on the clipboard when SEVERAL messages are
// copied; a single copied message is bare text, with nothing to place it in the trip by.
export interface PastedMessage { sender: string; text: string }

const BRACKET = /^‎?\[([^\]]*\d{1,2}:\d{2}[^\]]*)\]\s*([^:]+?):\s?(.*)$/;
const ANDROID_EXPORT = /^‎?(\d{1,4}[/.\-]\d{1,2}[/.\-]\d{2,4},\s*\d{1,2}:\d{2}(?:\s*[APap][Mm])?)\s-\s([^:]+?):\s?(.*)$/;

export function parsePasted(text: string): PastedMessage[] {
  const out: PastedMessage[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const m = line.match(BRACKET) ?? line.match(ANDROID_EXPORT);
    if (m) { out.push({ sender: m[2].trim(), text: m[3] }); continue; }
    if (out.length) out[out.length - 1].text += "\n" + line;   // a multi-line message
  }
  return out.filter((m) => m.text.trim());
}
