// Locale-tolerant parser for a WhatsApp `_chat.txt` export. This is the messy heart of
// Ingest (design spec §2 — "owns all messy WhatsApp-export parsing"). Real exports vary
// by OS and phone locale: iOS wraps the stamp in brackets, Android uses a dash; date
// order and separators differ; the "attached" marker is localized. We normalize all of
// that into structured RawLine records. Pure + deterministic (no I/O).

export interface RawLine {
  timestamp: string;   // ISO 8601 (best-effort; see note on locale below)
  sender: string;
  text: string;        // message body with any attachment marker stripped
  attachedFile?: string; // filename if this line attached media
  systemLine?: boolean;  // group-event lines ("X created group", encryption notice)
}

// Attachment markers across locales. WhatsApp writes the filename next to a localized
// "attached"/"file attached"/"<קובץ מצורף>" token. We match the FILENAME directly
// (it always looks like NAME.ext) which is far more robust than the localized words.
const FILE_RE =
  /([A-Za-z0-9][\w.\- ]*?\.(?:jpe?g|png|webp|heic|heif|gif|mp4|mov|3gp|mkv|webm|opus|m4a|aac|mp3|ogg|wav|pdf|vcf))/i;

// "<attached:" (iOS) / "(file attached)" (Android) / Hebrew/Arabic/RTL variants — used
// only to recognise that a line is media-bearing even before we grab the filename.
const ATTACH_HINT_RE = /attached|מצורף|مرفق|file attached|‎/i;

// iOS:  [03/06/2026, 14:23:11] Sender: message
// iOS:  [2026-06-03, 2:23:11 PM] Sender: message
const IOS_RE = /^‎?\[(.+?)\]\s*([^:]+?):\s?([\s\S]*)$/;
// Android: 03/06/2026, 14:23 - Sender: message
// Android: 6/3/26, 2:23 PM - Sender: message
const ANDROID_RE = /^‎?(.+?,\s*[\d:]+(?:\s*[APap][Mm])?)\s-\s([^:]+?):\s?([\s\S]*)$/;
// A line with a stamp but no "Sender:" is a system/group-event line.
const ANDROID_SYS_RE = /^‎?(.+?,\s*[\d:]+(?:\s*[APap][Mm])?)\s-\s([\s\S]*)$/;

export interface ParseOptions {
  // Prefer day-first (DD/MM) vs month-first (MM/DD) when ambiguous. WhatsApp follows the
  // exporting phone's locale; default day-first (most of the world). Auto-detected when a
  // value > 12 appears in a position.
  dayFirst?: boolean;
}

export function parseChat(text: string, options: ParseOptions = {}): RawLine[] {
  const rawLines = text.split(/\r?\n/);
  const dayFirst = detectDayFirst(rawLines, options.dayFirst);
  const out: RawLine[] = [];

  for (const line of rawLines) {
    if (!line.trim()) continue;
    const m = line.match(IOS_RE) ?? line.match(ANDROID_RE);
    if (m) {
      const [, stamp, sender, body] = m;
      out.push(buildLine(stamp, sender.trim(), body, dayFirst));
      continue;
    }
    // System line (has a stamp, no sender) — keep but flag.
    const sys = line.match(ANDROID_SYS_RE);
    if (sys && !line.includes(":")) {
      out.push({ ...buildLine(sys[1], "", sys[2], dayFirst), systemLine: true });
      continue;
    }
    // Continuation of the previous multi-line message.
    if (out.length) out[out.length - 1].text += "\n" + line;
  }
  return out;
}

function buildLine(stamp: string, sender: string, body: string, dayFirst: boolean): RawLine {
  const timestamp = parseStamp(stamp, dayFirst);
  const fileMatch = ATTACH_HINT_RE.test(body) ? body.match(FILE_RE) : body.match(FILE_RE);
  let attachedFile: string | undefined;
  let text = body;
  if (fileMatch) {
    attachedFile = fileMatch[1].trim();
    // Strip the marker + filename from the visible caption text.
    text = body.replace(FILE_RE, "").replace(/<\s*attached:?\s*>|\(file attached\)|[<>‎]/gi, "").trim();
  }
  return { timestamp, sender, text, attachedFile };
}

// Parse "03/06/2026, 14:23:11" / "6/3/26, 2:23 PM" / "2026-06-03, 14:23" → ISO. WhatsApp
// stamps carry no timezone, so this is naive local time (callers align to the trip
// window). Returns "" if unparseable.
export function parseStamp(stamp: string, dayFirst: boolean): string {
  const s = stamp.replace(/[‎‏]/g, "").trim();
  const mDate = s.match(/(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{2,4})/);
  const mTime = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([APap][Mm])?/);
  if (!mDate || !mTime) return "";

  let [, a, b, c] = mDate;
  let year: number, month: number, day: number;
  if (a.length === 4) {
    // ISO-ish YYYY-MM-DD
    year = +a; month = +b; day = +c;
  } else {
    day = dayFirst ? +a : +b;
    month = dayFirst ? +b : +a;
    year = +c < 100 ? 2000 + +c : +c;
  }

  let hour = +mTime[1];
  const min = +mTime[2];
  const sec = mTime[3] ? +mTime[3] : 0;
  const ampm = mTime[4]?.toLowerCase();
  if (ampm === "pm" && hour < 12) hour += 12;
  if (ampm === "am" && hour === 12) hour = 0;

  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(min)}:${pad(sec)}`;
}

// Heuristically decide day-first vs month-first: if any first-field value exceeds 12 it
// must be a day → day-first; if any second-field value exceeds 12 → month-first.
function detectDayFirst(lines: string[], override?: boolean): boolean {
  if (override != null) return override;
  for (const line of lines) {
    const m = line.match(/(\d{1,2})[/.\-](\d{1,2})[/.\-]\d{2,4}/);
    if (!m) continue;
    if (+m[1] > 12) return true;
    if (+m[2] > 12) return false;
  }
  return true; // default day-first (most locales)
}
