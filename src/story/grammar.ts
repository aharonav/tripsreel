// ─────────────────────────────────────────────────────────────────────────────
// The Edit Grammar — a composable, AI+rules-selected description of HOW to cut a film.
// See docs/edit-grammar.md. The grammar factors into 4 orthogonal layers:
//   L1 story archetype → a beat sheet (ordered slots) · L2 length tier prunes it ·
//   L3 music profile → cadence per section + climax anchor · L4 open/climax/end treatments.
//
// INVARIANT 0 (compile.ts onBeat): every cut lands on the beat grid — patterns only ever
// choose WHICH beats to cut on (every beat / bar / phrase), never between them.
//
// PHASE 1 (this module): the schema + the deterministic RULES that resolve a selection into a
// full EditGrammar. The Gemini archetype classifier (archetype.ts) feeds the selection; the
// compiler is wired to CONSUME the grammar in phase 2 (today it's persisted for inspection).
// ─────────────────────────────────────────────────────────────────────────────

export type Archetype = "travel" | "celebration" | "crew" | "mood" | "diary" | "review";
export type Ordering = "chronological" | "thematic" | "hybrid";
export type LengthTier = 15 | 30 | 60 | 90;
export type MusicProfile = "edm" | "lofi" | "cinematic" | "hiphop" | "pop";

export type SectionKind = "intro" | "verse" | "build" | "drop" | "chorus" | "outro";
export type CadencePattern = "phrase_hold" | "downbeat" | "half_bar" | "on_beat_burst";
export type ClimaxPattern = "ramp_hit" | "freeze_gap" | "speed_ramp" | "beat_montage" | "none";
export type OutroPattern = "boundary_lock" | "decelerate";
export type OpenPattern = "cold" | "title_card" | "establisher" | "chat_message" | "countdown" | "freeze_go";
export type EndPattern = "group_hold" | "freeze_names" | "slow_fade" | "cta_card" | "loop_back" | "to_be_continued";

export type SlotRole =
  | "hook" | "establisher" | "rising" | "roll_call" | "peak" | "resolution" | "send_off" | "chapter";
export type SlotEnergy = "low" | "build" | "peak" | "winddown";

export interface BeatSlot { role: SlotRole; energy: SlotEnergy; mustCover?: string[]; }
export type BeatSheet = BeatSlot[];

export interface MusicGrammar {
  profile: MusicProfile;
  cadenceBySection: Record<SectionKind, CadencePattern>;
  climaxPattern: ClimaxPattern;
  outro: OutroPattern;
  anticipationFrames: number; // global cut phase offset — cut N frames early so it FEELS on-beat
  // Length-aware cap on how long any single shot may hold (in bars). A short reel can't afford
  // long phrase-holds, so phrase_hold is clamped to this — keeps the pace punchy at 15/30s.
  maxHoldBars?: number;
}

export interface EditGrammar {
  archetype: Archetype;
  ordering: Ordering;
  lengthTier: LengthTier;
  beatSheet: BeatSheet;       // resolved + pruned to the tier
  music: MusicGrammar;
  open: OpenPattern;
  end: EndPattern;
}

// ── L1 · Archetype beat sheets (docs/edit-grammar.md §3) ─────────────────────
export const ARCHETYPE_BEAT_SHEETS: Record<Archetype, BeatSheet> = {
  travel: [
    { role: "hook", energy: "build" }, { role: "establisher", energy: "low" },
    { role: "rising", energy: "build" }, { role: "peak", energy: "peak" },
    { role: "resolution", energy: "winddown" }, { role: "send_off", energy: "low" },
  ],
  celebration: [
    { role: "hook", energy: "build" }, { role: "establisher", energy: "low" },
    { role: "rising", energy: "build" }, { role: "peak", energy: "peak" },
    { role: "resolution", energy: "build" }, { role: "send_off", energy: "winddown" },
  ],
  crew: [
    { role: "hook", energy: "build" }, { role: "roll_call", energy: "build" },
    { role: "rising", energy: "build" }, { role: "peak", energy: "peak" },
    { role: "send_off", energy: "winddown" },
  ],
  mood: [
    { role: "hook", energy: "build" }, { role: "rising", energy: "build" },
    { role: "peak", energy: "peak" }, { role: "resolution", energy: "winddown" },
  ],
  diary: [
    { role: "hook", energy: "build" }, { role: "chapter", energy: "build" },
    { role: "rising", energy: "build" }, { role: "peak", energy: "peak" },
    { role: "resolution", energy: "winddown" }, { role: "send_off", energy: "low" },
  ],
  review: [
    { role: "hook", energy: "build" }, { role: "chapter", energy: "build" },
    { role: "rising", energy: "build" }, { role: "peak", energy: "peak" },
    { role: "resolution", energy: "winddown" },
  ],
};

// ── L2 · Length tiers (docs §4) ──────────────────────────────────────────────
export interface LengthSpec { minShots: number; maxShots: number; avgShotSec: [number, number]; slotBudget: number; }
export const LENGTH_TIERS: Record<LengthTier, LengthSpec> = {
  15: { minShots: 8, maxShots: 15, avgShotSec: [0.8, 1.5], slotBudget: 4 },
  30: { minShots: 12, maxShots: 22, avgShotSec: [1.0, 2.0], slotBudget: 5 },
  60: { minShots: 20, maxShots: 35, avgShotSec: [1.5, 3.0], slotBudget: 6 },
  90: { minShots: 30, maxShots: 50, avgShotSec: [1.5, 3.5], slotBudget: 99 },
};

// Slot keep-priority when pruning to a tier's slot budget (lower = kept first). hook/peak are
// the spine and are never dropped; the closer is high priority; supporting slots yield first.
const SLOT_PRIORITY: Record<SlotRole, number> = {
  hook: 0, peak: 0, send_off: 1, rising: 2, roll_call: 3,
  establisher: 4, chapter: 4, resolution: 5,
};

// ── L3 · Music profile → cadence per section + climax (docs §5 genre grammars) ─
const PROFILE_CADENCE: Record<MusicProfile, Record<SectionKind, CadencePattern>> = {
  edm:       { intro: "phrase_hold", verse: "downbeat",    build: "half_bar", drop: "on_beat_burst", chorus: "on_beat_burst", outro: "phrase_hold" },
  lofi:      { intro: "phrase_hold", verse: "phrase_hold", build: "downbeat", drop: "downbeat",      chorus: "phrase_hold",   outro: "phrase_hold" },
  cinematic: { intro: "phrase_hold", verse: "phrase_hold", build: "half_bar", drop: "downbeat",      chorus: "downbeat",      outro: "phrase_hold" },
  hiphop:    { intro: "downbeat",    verse: "downbeat",    build: "half_bar", drop: "on_beat_burst", chorus: "half_bar",      outro: "downbeat" },
  pop:       { intro: "phrase_hold", verse: "downbeat",    build: "half_bar", drop: "on_beat_burst", chorus: "half_bar",      outro: "downbeat" },
};
const PROFILE_CLIMAX: Record<MusicProfile, ClimaxPattern> = {
  edm: "ramp_hit", lofi: "none", cinematic: "none", hiphop: "ramp_hit", pop: "ramp_hit",
};
const PROFILE_OUTRO: Record<MusicProfile, OutroPattern> = {
  edm: "boundary_lock", lofi: "decelerate", cinematic: "decelerate", hiphop: "boundary_lock", pop: "boundary_lock",
};

// ── L4 · Default open/end treatments by archetype + tier (overridable by the classifier) ──
function defaultOpen(archetype: Archetype, tier: LengthTier): OpenPattern {
  if (tier === 15) return "cold";                       // no standalone title card under 30s
  if (archetype === "travel") return "establisher";
  if (archetype === "celebration" || archetype === "crew") return "chat_message"; // native hook
  if (archetype === "review") return "countdown";
  return "title_card";
}
function defaultEnd(archetype: Archetype, tier: LengthTier): EndPattern {
  if (tier === 15) return "loop_back";                  // drives replays on the shortest cut
  if (archetype === "review") return "cta_card";
  if (tier >= 60) return "freeze_names";
  return "group_hold";
}

// Prune a beat sheet down to a tier's slot budget by keep-priority, preserving narrative order.
export function pruneBeatSheet(sheet: BeatSheet, tier: LengthTier): BeatSheet {
  const budget = LENGTH_TIERS[tier].slotBudget;
  if (sheet.length <= budget) return [...sheet];
  const ranked = sheet
    .map((slot, i) => ({ slot, i, pri: SLOT_PRIORITY[slot.role] ?? 9 }))
    .sort((a, b) => a.pri - b.pri || a.i - b.i)
    .slice(0, budget)
    .sort((a, b) => a.i - b.i); // back to narrative order
  return ranked.map((r) => r.slot);
}

export interface GrammarSelection {
  archetype: Archetype;
  ordering?: Ordering;
  lengthTier: LengthTier;
  profile: MusicProfile;
  open?: OpenPattern;
  end?: EndPattern;
}

// The rules engine: resolve a (classified) selection into a complete EditGrammar.
export function selectGrammar(sel: GrammarSelection): EditGrammar {
  const archetype = sel.archetype;
  const tier = sel.lengthTier;
  const ordering: Ordering = sel.ordering
    ?? (archetype === "crew" || archetype === "mood" || archetype === "review" ? "thematic" : "chronological");
  return {
    archetype,
    ordering,
    lengthTier: tier,
    beatSheet: pruneBeatSheet(ARCHETYPE_BEAT_SHEETS[archetype], tier),
    music: {
      profile: sel.profile,
      cadenceBySection: PROFILE_CADENCE[sel.profile],
      climaxPattern: PROFILE_CLIMAX[sel.profile],
      outro: PROFILE_OUTRO[sel.profile],
      anticipationFrames: 2,
      // Short reels stay punchy (≤1 bar/shot); longer keepsakes may breathe across phrases.
      maxHoldBars: tier <= 30 ? 1 : tier === 60 ? 2 : 4,
    },
    open: sel.open ?? defaultOpen(archetype, tier),
    end: sel.end ?? defaultEnd(archetype, tier),
  };
}

// Map a target seconds value to the nearest length tier (the editor exposes 15/30/60/90).
export function tierForSeconds(sec: number): LengthTier {
  const tiers: LengthTier[] = [15, 30, 60, 90];
  return tiers.reduce((best, t) => (Math.abs(t - sec) < Math.abs(best - sec) ? t : best), 30 as LengthTier);
}
