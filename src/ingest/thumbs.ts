import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import sharp from "sharp";
import { mediaTypeForFile } from "./media";

// Thumbnail generator for the Advanced selection grid — small JPEGs the UI shows so the user
// recognises each shot. Images downscale via sharp; videos grab an early frame via ffmpeg.
// Best-effort per file (a failure just means that item has no thumb; the grid degrades to its
// filename). Audio has no thumbnail.

const exec = promisify(execFile);
const THUMB = 320;

async function mapPool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let idx = 0;
  const worker = async () => { while (idx < items.length) { out.push(await fn(items[idx++])); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  return out;
}

export interface ThumbItem { id: string; file: string; }

// Write outDir/<id>.jpg for each item; returns the ids that got a thumbnail.
// `size` is the long-edge bound: 320 for grid thumbs (the default), ~1280 for the live-preview
// variants the in-browser player composites — full camera-roll JPEGs (12MP+) stall a phone's
// timeline at every cut, which drags the music back with it.
export async function makeThumbnails(mediaDir: string, outDir: string, items: ThumbItem[], concurrency = 6, size = THUMB): Promise<string[]> {
  mkdirSync(outDir, { recursive: true });
  const done: string[] = [];
  await mapPool(items, concurrency, async (it) => {
    const src = join(mediaDir, it.file);
    const out = join(outDir, `${it.id}.jpg`);
    const type = mediaTypeForFile(it.file);
    try {
      if (type === "image") {
        // .rotate() applies the EXIF orientation tag: phones store portrait shots as landscape pixels
        // + "rotate 90°", and sharp strips that tag on output — without it the thumb comes out sideways.
        await sharp(src, { failOn: "none" }).rotate().resize(size, size, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: size > THUMB ? 80 : 70 }).toFile(out);
        done.push(it.id);
      } else if (type === "video") {
        await exec("ffmpeg", ["-nostdin", "-hide_banner", "-ss", "0.5", "-i", src, "-frames:v", "1", "-vf", `scale=${size}:-1`, "-y", out]);
        done.push(it.id);
      }
    } catch {
      // no thumb for this item — grid falls back to the filename
    }
  });
  return done;
}
