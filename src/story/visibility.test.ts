import { describe, it, expect } from "vitest";
import { buildSelectionGrid } from "./edits";
import { Curation } from "./provider";
import type { Timeline } from "../ingest/timeline";

// THE INVARIANT: a photo the user added themselves is ALWAYS visible in the strip.
// Three separate bugs shipped as "I can't see my photo" — staged uploads absent from the strip, a
// cake hidden by a degenerate perceptual hash, and a duplicate-hidden shot that re-picking silently
// skipped. Each had a different cause and the same symptom, because each let the strip hide
// something the user had explicitly asked for. This test is the fourth-time guard.
const media = (over: Partial<Timeline["media"][number]> & { id: string }): Timeline["media"][number] => ({
  file: `${over.id}.jpg`, type: "image" as const, source: "whatsapp" as const,
  placement: "message" as const, included: true, ...over,
});
const REAL = "1100101001011010".repeat(4);   // information-rich hash

const tl = (items: Timeline["media"]): Timeline =>
  ({ media: items, messages: [], chatName: "t" } as unknown as Timeline);
const cur = (ids: string[]): Curation =>
  ({ title: "t", template: "cinematic", music: "m.mp3",
     moments: ids.map((id) => ({ mediaId: id, role: "journey" as const, energy: "warm" as const })) });

describe("the user's own photos are never hidden", () => {
  it("survives the duplicate collapse even when a chat copy is the one in the cut", () => {
    const grid = buildSelectionGrid(
      tl([media({ id: "chat", phash: REAL }), media({ id: "mine", phash: REAL, source: "upload" })]),
      cur(["chat"]), ["chat"]);
    const shown = grid.filter((g) => !g.greyed || g.included).map((g) => g.mediaId);
    expect(shown).toContain("mine");
    expect(grid.find((g) => g.mediaId === "mine")!.greyed).toBe(false);
  });

  it("survives the quality gate (a blurry or screenshot-looking upload still shows)", () => {
    const grid = buildSelectionGrid(
      tl([media({ id: "mine", source: "upload", included: false, dropReason: "blurry" })]),
      cur([]), []);
    expect(grid.find((g) => g.mediaId === "mine")!.greyed).toBe(false);
  });

  it("wins the duplicate group outright — the chat copy yields, not the user's", () => {
    const grid = buildSelectionGrid(
      tl([media({ id: "chat", phash: REAL }), media({ id: "mine", phash: REAL, source: "upload" })]),
      cur(["chat"]), ["chat"]);
    expect(grid.find((g) => g.mediaId === "chat")!.dropReason).toBe("duplicate");
    expect(grid.find((g) => g.mediaId === "mine")!.dropReason).toBeUndefined();
  });
});
