// Place freshly-uploaded photos into the trip — standalone, so it can run the MOMENT the upload
// finishes instead of waiting for the next re-cut.
//
// The same pass runs inside plan.ts (before ingest), but that only happens on a re-roll, so a user
// who had just added twelve photos saw them parked at the front of the strip with no idea where
// they would land. Running it here means the answer exists within seconds of the upload, and the
// re-plan simply honours it.
//
// Input:  --media-dir <dir with the added files>  --added a.jpg,b.jpg  --timeline timeline.json
// Output: {"a.jpg":"IMG-20260604-WA0073.jpg", …} on stdout — added file → the trip file it follows.
import { readFileSync } from "node:fs";
import { placeAddedPhotos } from "../storybrief/place";

const arg = (n: string, d?: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : d;
};

const mediaDir = arg("media-dir");
const timelinePath = arg("timeline");
const added = (arg("added") || "").split(",").map((s) => s.trim()).filter(Boolean);
const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;

if (!mediaDir || !timelinePath || !added.length || !key) {
  process.stdout.write("{}");           // nothing to do — the caller keeps the trip-end default
  process.exit(0);
}

const timeline = JSON.parse(readFileSync(timelinePath, "utf8")) as {
  media: { file: string; timestamp?: string; type?: string; included?: boolean }[];
};
const trip = timeline.media
  .filter((m) => m.timestamp && (m.type ?? "image") === "image" && m.included !== false && !added.includes(m.file))
  .map((m) => ({ file: m.file, timestamp: m.timestamp }));

// Wrapped rather than top-level await: this repo compiles to CJS, where esbuild rejects it
// ("Top-level await is currently not supported with the cjs output format").
async function main() {
  console.error(`place: ${added.length} added, ${trip.length} trip photos, media-dir ${mediaDir}`);
  const out = await placeAddedPhotos(added.map((file) => ({ file })), trip, { apiKey: key!, mediaDir: mediaDir! });
  console.error(`place: ${out.size} placed`);
  process.stdout.write(JSON.stringify(Object.fromEntries(out)));
}
main().catch((e) => { console.error(`place: ${e instanceof Error ? e.message : e}`); process.stdout.write("{}"); });
