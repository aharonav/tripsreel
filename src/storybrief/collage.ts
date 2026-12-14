import sharp, { type OverlayOptions } from "sharp";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// ─────────────────────────────────────────────────────────────────────────────
// CONTACT SHEET — every trip photo tiled into ONE labelled image.
//
// Gemini tokenizes an image by AREA, not by how much is in it: 251 photos as a single sheet costs
// ~8.5k tokens, where the same 251 sent individually would cost ~280k. That's what lets the model
// finally see the WHOLE trip instead of the 64-photo sample it gets today (the cap that was really
// deciding the reel — see GEMINI_MAX_IMAGES in cli/plan.ts).
//
// Each cell is stamped with its mediaId, so the model answers in ids we can resolve directly with no
// index mapping. Measured on a 251-photo trip: all 158 returned ids were valid.
// ─────────────────────────────────────────────────────────────────────────────

export interface CollageItem { id: string; file: string }
export interface CollageOptions {
  mediaDir: string;
  cell?: number;          // px per cell; 256 reads reliably, incl. dark/blurry night shots
  concurrency?: number;   // decode workers (this is CPU-bound sharp work)
  maxCells?: number;      // payload guard — inline requests must stay under ~20MB
}
export interface Collage { jpeg: Buffer; cols: number; rows: number; ids: string[] }

async function mapPool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let idx = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
    while (idx < items.length) { const i = idx++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

function label(id: string, cell: number): Buffer {
  // High-contrast monospace on an opaque plate — this has to survive JPEG at cell scale, because a
  // misread label means a mediaId we can't resolve.
  const w = 14 + id.length * 11;
  return Buffer.from(
    `<svg width="${cell}" height="30"><rect width="${w}" height="26" fill="black" opacity="0.9"/>` +
    `<text x="4" y="19" font-family="monospace" font-size="20" font-weight="bold" fill="#00FF88">${id}</text></svg>`,
  );
}

export async function buildCollage(items: CollageItem[], opts: CollageOptions): Promise<Collage> {
  const cell = opts.cell ?? 256;
  const list = opts.maxCells ? items.slice(0, opts.maxCells) : items;
  if (!list.length) return { jpeg: Buffer.alloc(0), cols: 0, rows: 0, ids: [] };

  // Slightly wide (16:10-ish) so the sheet stays close to a normal image aspect.
  const cols = Math.ceil(Math.sqrt(list.length * 1.6));
  const rows = Math.ceil(list.length / cols);

  const cells = await mapPool(list, opts.concurrency ?? 8, async (m) => {
    try {
      return await sharp(readFileSync(join(opts.mediaDir, m.file)), { failOn: "none" })
        .rotate().resize(cell, cell, { fit: "cover" }).jpeg({ quality: 80 }).toBuffer();
    } catch { return null; }   // unreadable file → that cell stays background
  });

  const comps: OverlayOptions[] = [];
  const ids: string[] = [];
  for (let i = 0; i < list.length; i++) {
    if (!cells[i]) continue;
    const left = (i % cols) * cell, top = Math.floor(i / cols) * cell;
    comps.push({ input: cells[i]!, left, top });
    comps.push({ input: label(list[i].id, cell), left, top });
    ids.push(list[i].id);
  }

  const jpeg = await sharp({ create: { width: cols * cell, height: rows * cell, channels: 3, background: "#111" } })
    .composite(comps).jpeg({ quality: 82 }).toBuffer();
  return { jpeg, cols, rows, ids };
}

// Told to the model alongside the sheet so it reads the labels rather than guessing positions.
export function collageInstruction(count: number): string {
  return [
    "",
    `THE PHOTOS: you are given ONE contact sheet containing ALL ${count} trip photos.`,
    'Each cell is labelled in its TOP-LEFT corner with its mediaId in green monospace (e.g. "m184").',
    "Every \"media\" value you return MUST be one of those mediaIds, read from the labels.",
    "Cells run left-to-right, top-to-bottom in CHRONOLOGICAL order, so the sheet reads as the trip's timeline.",
    "Cells are small: look carefully at dark, night-time or blurry cells — a candle-lit birthday moment",
    "is often the dimmest cell on the sheet and is still the emotional peak.",
  ].join("\n");
}
