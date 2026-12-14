import { StoryBrief, BriefCaption } from "./brief";
import { Role, Energy, MediaType } from "../editplan/types";
import { TemplateName } from "./templates";

// ─────────────────────────────────────────────────────────────────────────────
// The Curation is the contract between the AI and the engine code.
//
// Per the design spec §3, the division of labour is strict:
//   • The LLM decides WHICH moments, WHAT order, WHICH captions, WHAT energy,
//     motifs and vibe — and nothing else. That is a `Curation` (pure editorial JSON).
//   • Engine *code* (see compose.ts) decides the exact timings, transitions,
//     Ken Burns, beat-syncs — producing the EditPlan.
//
// Keeping render-craft out of the Curation is what lets the AI be swapped or A/B'd
// without touching the renderer, and lets the renderer improve without touching AI.
// ─────────────────────────────────────────────────────────────────────────────

// Editorial intent to feature a clip's own/attached sound (nat-sound). The compiler
// turns this into render-level gain/duck defaults; `mediaId` may point at a voice note.
export interface NatSoundIntent { mediaId?: string; }

// One editorially-chosen moment. Note: NO kenBurns / transition / beats / gain here —
// those are craft decisions owned by the compiler, not the AI.
export interface CuratedMoment {
  mediaId: string;
  role: Role;
  energy: Energy;
  caption?: BriefCaption;
  // The single climax landed on the music's drop (flash + zoom-punch + confetti).
  isDrop?: boolean;
  // Accelerating zoom/shake clip that builds tension *into* the drop.
  isBuildup?: boolean;
  // DIRECTOR MODE (the user ordered the shots): a starred shot — holds 2 bars and fires the boom
  // on the accent it lands on; the first star is also the drop. See story/director.ts.
  isHighlight?: boolean;
  // Bars this shot holds, decided by the director fit so a star lands on its accent. Compile
  // honours it over the role-based cadence.
  holdBars?: number;
  // Crop override: the director's ending is a photo the user chose, shown full-frame ("cover"),
  // not the group-closer's letterbox ("contain").
  fit?: "cover" | "contain";
  // Hard contract: a data-driven must-include the compiler may not silently drop.
  mustInclude?: boolean;
  // The user explicitly chose this shot — pinned it in the editor, or uploaded it themselves. It
  // is NEVER dropped to make room for an AI pick: they asked for it, so it's in the film.
  userPick?: boolean;
  // The group laughed at this one in the chat (😂/🤣/lol reply). A cheap, purely textual signal.
  funny?: boolean;
  // Media type of `mediaId` (default "image"). "audio" is never a standalone moment.
  mediaType?: MediaType;
  // For video: the in-point (seconds) into the source clip.
  trimStartSec?: number;
  // Feature this shot's own/attached sound, ducking the music bed (see NatSound).
  natSound?: NatSoundIntent;
  // Explicit beat budget assigned by the music scheduler (scheduleToMusic) so the drop
  // lands on the drop. When set, the compiler trusts it and won't phrase-snap this cut.
  beats?: number;
  // How many distinct people are in this shot (baked from face analysis at plan time). Lets the
  // length trim prefer people shots over scenery WITHOUT re-running face detection on re-roll.
  peopleCount?: number;
  // The face-cluster ids in this shot (from face analysis). Lets the trim avoid showing the SAME
  // person in two solo close-ups — the "why is Dany on screen twice?" artifact.
  people?: number[];
  // Normalized face centroid (0..1) — the crop focal point so a 9:16 cover-crop keeps faces in frame.
  faceSpan?: [number, number];   // how far the faces reach (0..1 of width) — pan across a wide group
  imgW?: number;
  imgH?: number;
  focusX?: number;
  focusY?: number;
  // Perceptual hash (dHash, 64 bits) — lets the trim keep visually-similar shots out of one cut
  // even when they were taken days apart (the burst dedup only covers a 150s window).
  phash?: string;
  // The source filename. Media ids are stable hashes now, so the FILE is what orders a batch of
  // photos shared on one WhatsApp message (IMG-…-WA0024 before …WA0026 = chat arrival order).
  file?: string;
}

export interface Curation {
  title: string;
  template: TemplateName;     // adaptive vibe → template choice (AI direction)
  music: string;             // chosen track (its beat map drives compile-time timing)
  moments: CuratedMoment[];  // ordered into the arc: hook → journey → buildup → drop → send_off
  openTitle?: { title: string; subtitle?: string };
  endTitle?: { title: string; subtitle?: string; url?: string }; // url = viral CTA
  // Ranked stand-ins for the climax, best first (celebration replies → the AI's visual pick →
  // most-reacted). If the user removes the drop, we promote the next of THESE rather than falling
  // back to "latest high-energy shot", which loses every signal that made the first pick good.
  heroCandidates?: string[];
  // Ranked spare shots the AI didn't name, drawn on ONLY when a requested length needs more than
  // `moments` provides (a 90s reel is ~51 shots on a fast track; the brief often names ~35). Kept
  // separate rather than merged into `moments` so a short cut is never diluted with non-AI picks.
  reserve?: CuratedMoment[];
}

// How long the film should be — selects how many moments to keep (the beat budget at
// compile time governs the final runtime). Free shareable cut vs paid keepsake.
export type Length = "short" | "long";

export interface CurateOptions {
  length?: Length;            // default "short" (~60s viral unit)
  template?: TemplateName;    // force a template; else the provider picks from the vibe
  ctaUrl?: string;            // viral CTA placed on the closing card
}

// ─────────────────────────────────────────────────────────────────────────────
// The swappable AI boundary. THE PROVIDER NAME NEVER LEAKS PAST THIS INTERFACE
// (design moat §1: positioning is "your trip, beautifully filmed", never "powered
// by <vendor>"). The default adapter (RulesProvider) is deterministic and offline so
// the whole engine is golden-testable; a real multimodal adapter (Gemini, Claude, …)
// implements the same single method and drops straight in.
// ─────────────────────────────────────────────────────────────────────────────
export interface LLMProvider {
  readonly name: string;
  curate(brief: StoryBrief, options: CurateOptions): Promise<Curation>;
}
