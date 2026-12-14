// CAPTIONS SURVIVE THE CUT.
//
// "The chat writes the captions" is the product. But a caption was stored as a property of the
// SHOT the AI happened to pick, and three later stages each pick a different set of shots —
// trim-to-length, the length loop, and the user's own curation. Every one of them could silently
// drop a captioned photo, and the message went with it. Measured on a real 90s reel: Gemini
// captioned 11 of 34 photos, the trim left 4, and hand-picking 36 shots left ONE. The user's
// verdict was "the whatsapp messages were missing" — they were, and the pipeline did it.
//
// A chat message describes a MOMENT, not a JPEG. So when its photo doesn't make the cut, the
// message moves to the nearest surviving shot instead of dying with it. This runs LAST, once the
// final shot list is settled, which is the only place it can't be undone by a later pass.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Curation, CuratedMoment } from "./provider";
import { usablePhash, hammingLE, PHASH_DUP_MAX } from "./trim";

// HOW FAR A MESSAGE MAY TRAVEL — and the answer turned out to be "barely at all".
//
// The first version allowed 4 hours, reasoning that a message belongs to the afternoon it was
// sent in. It doesn't. Shipped, it moved "מבוגר אחראי" (a joke about who the responsible adult is,
// in one specific photo) four photos down the beach onto a picture of nobody in particular, and
// the user's reaction was immediate: "not sure it is for this image". A chat message is about the
// PHOTO, not the hour.
//
// So a caption may only move to another frame of the SAME SCENE — a near-duplicate by perceptual
// hash, minutes apart — which is the one case where the picture the message was written about is
// genuinely still on screen. Anywhere else it is silence, and silence is right: if the user cut
// the photo, they cut the joke with it.
const MAX_DRIFT_MS = 15 * 60_000;
// "Same shot" must mean SAME SHOT. Distance 5 looked reasonable until it was measured against a
// real trip: holiday photos are smooth (sky up, sand down) so their hashes are mostly zeros, and
// one photo's hash sat within distance 5 of TWENTY-SIX unrelated pictures. Only PHASH_DUP_MAX (1)
// — the threshold the burst dedup itself trusts — actually means "another frame of this moment".
const SAME_SCENE_MAX = PHASH_DUP_MAX;

const sameScene = (a: CuratedMoment, b: CuratedMoment) =>
  usablePhash(a.phash) && usablePhash(b.phash) && hammingLE(a.phash, b.phash, SAME_SCENE_MAX);

const tsMs = (id: string, tsOf: Map<string, string>) => {
  const t = Date.parse(tsOf.get(id) || "");
  return Number.isNaN(t) ? null : t;
};

/**
 * Re-home the chat messages whose photos were cut. `pool` is the full curation (where the story
 * pass wrote its captions); `cut` is what the reel will actually play. A message only moves to
 * another frame of the SAME SCENE (near-duplicate phash, ≤15min) — otherwise it is dropped rather
 * than guessed. Never overwrites a caption already on a kept shot, never touches the send-off.
 */
export function reattachCaptions(cut: Curation, pool: Curation, tsOf: Map<string, string>): Curation {
  const kept = new Set(cut.moments.map((m) => m.mediaId));
  const orphans = pool.moments.filter(
    (m) => m.caption?.text && m.caption.role !== "send_off" && !kept.has(m.mediaId),
  );
  if (!orphans.length) return cut;

  const moments: CuratedMoment[] = cut.moments.map((m) => ({ ...m }));
  const taken = new Set<number>(moments.map((m, i) => (m.caption?.text ? i : -1)).filter((i) => i >= 0));
  let moved = 0, tooFar = 0;

  // Nearest-first, so when two orphans compete for the same shot the closer one wins.
  for (const o of orphans) {
    const t = tsMs(o.mediaId, tsOf);
    if (t === null) continue;                       // undated (an upload) — no anchor to move from
    let best = -1, bestD = Infinity;
    for (let i = 0; i < moments.length; i++) {
      if (taken.has(i)) continue;                   // that shot already speaks
      if (!sameScene(o, moments[i])) continue;      // a different picture → a different message
      const mt = tsMs(moments[i].mediaId, tsOf);
      if (mt === null) continue;
      const d = Math.abs(mt - t);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0) { tooFar++; continue; }           // nothing from that scene survived — stay silent
    if (bestD > MAX_DRIFT_MS) { tooFar++; continue; }
    moments[best] = { ...moments[best], caption: { ...o.caption!, media: moments[best].mediaId } };
    taken.add(best);
    moved++;
  }

  if (moved || tooFar) {
    console.error(`captions: ${moved} chat message(s) re-attached to the nearest kept shot` +
      (tooFar ? ` (${tooFar} left silent — the photo they were written about isn't in the cut)` : ""));
  }
  return moved ? { ...cut, moments } : cut;
}

// ─────────────────────────────────────────────────────────────────────────────
// THE LEDGER. Captions are decided ONCE, by the planner's dedicated caption run, and written to
// plans/<job>/captions.json keyed by FILE NAME (media ids are renumbered whenever photos are
// added). A re-flow — changing the length, re-picking tiles — has no Gemini and no images, and
// doesn't need them: it just re-applies the judgement that was already made.
//
// This is what makes a hand-curated reel keep its voice. Before it, the user's own 34-shot
// selection played with one caption, because the AI had judged captions against a DIFFERENT set
// of shots and everything else fell on the floor.
// ─────────────────────────────────────────────────────────────────────────────
export function applyCaptionLedger(cut: Curation, dir: string, fileOf: Map<string, string>): Curation {
  let ledger: Record<string, { text: string; sender?: string }>;
  try { ledger = JSON.parse(readFileSync(join(dir, "captions.json"), "utf8")); } catch { return cut; }
  const spoken = new Set(cut.moments.map((m) => m.caption?.text).filter(Boolean));
  let changed = false;
  const moments = cut.moments.map((m) => {
    if (m.caption?.text) return m;                       // already speaking
    const hit = ledger[fileOf.get(m.mediaId) ?? ""];
    if (!hit || spoken.has(hit.text)) return m;          // never say the same line twice
    spoken.add(hit.text); changed = true;
    return { ...m, caption: { media: m.mediaId, text: hit.text, sender: hit.sender } };
  });
  return changed ? { ...cut, moments } : cut;
}
