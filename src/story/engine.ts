import { EditPlan } from "../editplan/types";
import { validateEditPlan } from "../editplan/validate";
import { MusicMap, secPerBeat, dropCandidates, preferLabeled } from "../editplan/beatmap";
import { pickHighlight, windowMusicMap } from "../editplan/highlight";
import { StoryBrief, loadStoryBrief } from "./brief";
import { LLMProvider, Curation, CurateOptions } from "./provider";
import { RulesProvider } from "./providers/rules";
import { composeEditPlan, ComposeOptions } from "./compose";
import { scheduleToMusic, estimateArc } from "./schedule";
import { applyEdits, SelectionEdits } from "./edits";

export interface PlanOptions extends CurateOptions, ComposeOptions {
  // When provided, the engine schedules content against the song structure (climax on the
  // drop, build-up in the build section). Pass the same MusicMap you compile/render with.
  music?: MusicMap;
  // The reel length the USER asked for, in seconds. When set, the music highlight window is sized
  // to THIS rather than to the content's natural length — so "90s" actually yields a 90s reel.
  // Without it the window is content-sized, and any track whose structure makes the compiler hold
  // shots longer silently produces a SHORT reel (a 90s request came out 60s). Capped by the track.
  targetSec?: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// StoryEngine — the moat boundary (design spec §1, §3).
//
//   StoryBrief ──[LLMProvider.curate]──▶ Curation ──[composeEditPlan]──▶ EditPlan
//        (AI's editorial direction)            (deterministic craft rules)
//
// The LLM provider is injected and hidden: callers depend on StoryEngine, never on a
// vendor. The default provider is deterministic & offline (RulesProvider) so the whole
// engine is golden-testable; pass a real multimodal adapter to swap the AI without
// touching the renderer. Output is always a validated EditPlan ready for compile+render.
// ─────────────────────────────────────────────────────────────────────────────
export class StoryEngine {
  private readonly provider: LLMProvider;

  constructor(provider: LLMProvider = new RulesProvider()) {
    this.provider = provider;
  }

  get providerName(): string {
    return this.provider.name;
  }

  // Full pipeline: brief → curation → (schedule to music) → EditPlan (validated).
  async plan(brief: StoryBrief, options: PlanOptions = {}): Promise<EditPlan> {
    let curation = await this.curate(brief, options);
    if (options.music) curation = scheduleToMusic(curation, options.music);
    return this.compose(curation, options);
  }

  // Fit the edit to a FULL track: derive the film's natural length + climax position from
  // the content, pick the catchy highlight window of that length with the music drop at the
  // climax (Instagram-style "play the פזמון"), window the structure, schedule against it,
  // and compose. Returns the plan + the music in-point (for the renderer) + the windowed map.
  async planFitToMusic(
    brief: StoryBrief, fullMusic: MusicMap, options: PlanOptions = {},
  ): Promise<{ plan: EditPlan; musicStartSec: number; music: MusicMap }> {
    return this.fitCurationToMusic(await this.curate(brief, options), fullMusic, options);
  }

  // The highlight-fit step alone, from a curation — reused by planFitToMusic and by the
  // Advanced re-flow (so an edited cut re-picks its catchy window + keeps the drop on climax).
  fitCurationToMusic(
    curation: Curation, fullMusic: MusicMap, options: PlanOptions = {},
  ): { plan: EditPlan; musicStartSec: number; music: MusicMap } {
    const spb = secPerBeat(fullMusic.beats);
    const barSec = 4 * spb;
    // FOUR ON THE FLOOR: every shot is exactly 1 bar — hook included. Only the drop (the boom hold)
    // and the closing group shot get 2. The window is sized so the track's drop arrives at exactly
    // preDropShots x 1 bar, which is what lets the compiler cut 1-1-1 without stretching anything.
    const barsOf = (m: Curation["moments"][number]) =>
      (m.role === "peak" || m.role === "send_off") ? 2 : 1;
    const countBars = (): { estBars: number; dropBars: number; hasDrop: boolean } => {
      let est = 0, db = 0, has = false;
      for (const m of curation.moments) {
        if (m.isDrop && !has) { db = est; has = true; }
        est += barsOf(m);
      }
      return { estBars: est, dropBars: db, hasDrop: has };
    };
    let { estBars, dropBars, hasDrop } = countBars();

    // THE ANCHOR WINS, THE ORDER BENDS. A starred highlight late in the chronology needs the
    // musical drop to arrive `dropBars` bars into the window — but the track's drops sit where
    // they sit. Pick the drop that can SUPPORT that build (among feasible ones, the longest
    // energy ramp); if even the deepest drop can't, the highlight MOVES EARLIER to the bar the
    // drop can reach, and the photos that no longer fit before it play right after — otherwise
    // the boom fires bars away from any audible drop (observed on a real 90s reel).
    let anchoredMusic = fullMusic;
    let anchorFeasible = true;
    if (hasDrop && dropBars > 0) {
      const cands = dropCandidates(fullMusic);
      if (cands.length) {
        const firstDb = fullMusic.downbeats?.[0] ?? 0;
        const dur = fullMusic.durationSec || fullMusic.beats[fullMusic.beats.length - 1];
        const estSecAll = estBars * barSec + barSec;
        const supBars = (t: number) => Math.max(0, Math.floor((t - firstDb) / barSec + 1e-6));
        const fits = (c: { t: number }) =>
          supBars(c.t) >= dropBars && c.t - dropBars * barSec + estSecAll <= dur + 2 * barSec;
        // A labelled drop that can support the build beats any energy onset (see preferLabeled);
        // onsets only step in when no labelled drop sits deep enough for this highlight.
        const pool = preferLabeled(cands.filter(fits));
        const chosen = (pool.length ? pool : cands).reduce((a, b) => {
          // No fully-feasible drop → prefer the one supporting the MOST build bars, ramp as tiebreak.
          if (pool.length) return b.rampSec > a.rampSec ? b : a;
          const sa = Math.min(supBars(a.t), dropBars), sb = Math.min(supBars(b.t), dropBars);
          return sb > sa || (sb === sa && b.rampSec > a.rampSec) ? b : a;
        });
        // Energy-derived candidates sit at curve resolution — snap the anchor to the bar grid.
        const snapDb = (t: number) => fullMusic.downbeats?.length
          ? fullMusic.downbeats.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a)) : t;
        const anchorT = snapDb(chosen.t);
        const achievable = Math.min(dropBars, supBars(anchorT));
        // NEVER SQUEEZE THE OPENER. If the anchor can't support the full build, the highlight
        // moves to the bar it CAN reach (below). When even that is impossible — the only usable
        // drop is in the track's first bar — we abandon exact placement entirely rather than
        // cram N shots into fewer bars, which is what made the first image flash by.
        if (achievable < 1) { anchorFeasible = false; }
        else if (achievable < dropBars) {
          const ms = curation.moments;
          const dropIdx = ms.findIndex((m) => m.isDrop);
          const pre = ms.slice(0, dropIdx);
          const post = ms.slice(dropIdx + 1);
          const bIdx = pre.map((m) => !!m.isBuildup).lastIndexOf(true);
          const buildup = bIdx >= 0 ? pre[bIdx] : null;
          const rest = pre.filter((_, i) => i !== bIdx);
          const keepN = Math.max(0, achievable - (buildup ? 1 : 0));
          const overflow = rest.slice(keepN);
          curation = { ...curation, moments: [
            ...rest.slice(0, keepN), ...(buildup ? [buildup] : []), ms[dropIdx], ...overflow, ...post,
          ] };
          ({ estBars, dropBars, hasDrop } = countBars());
        }
        anchoredMusic = { ...fullMusic, dropSec: anchorT };
      }
    }
    // The user's chosen length wins when given; otherwise fall back to the content's natural size.
    // (Content-sizing alone is why a 90s pick could render 60s: if the track's structure made the
    // compiler hold shots longer, fewer fit and the window — hence the reel — just came up short.)
    const contentSec = Math.max(barSec * 6, estBars * barSec + barSec);
    // The sign-off card is APPENDED to the reel, not carved out of it: a 30s pick still gets 30s of
    // photos, and the card rides on 2 extra bars after them.
    // Every reel ends on a closing card now (typed line → group's send-off → the fallback bookend),
    // so always reserve its 2 bars in the window, otherwise the card crams the tail.
    const closingSec = (options.closingLine?.trim() || options.closingFallback?.trim()) ? 2 * barSec : 0;
    // Size the window to the ACTUAL content (the shots at bar cadence), NOT the target length. The
    // target already drove the shot COUNT (shotsForSeconds), so content ≈ target when there are
    // enough shots. Padding the window UP to the target when a trip has too few shots (e.g. 30 shots
    // → 67s of video for a 90s pick) left the music running ~25s past where the video ended. Fitting
    // the content keeps music and video the same length; too few shots simply yields a shorter reel.
    const estSec = contentSec + closingSec;
    const dropRel = hasDrop && estBars > 0 ? dropBars / estBars : estimateArc(curation).dropFraction;
    // Exact placement: with 1 bar per shot the drop must arrive at precisely dropBars x barSec —
    // bar-aligned, so the compiler's 1-1-1 cadence meets the boom with no residual stretch.
    const h = pickHighlight(anchoredMusic, estSec, { dropRel, ...(hasDrop && anchorFeasible ? { dropAtSec: dropBars * barSec } : {}) });
    const music = windowMusicMap(anchoredMusic, h);
    const plan = this.compose(scheduleToMusic(curation, music), options);
    return { plan, musicStartSec: h.startSec, music };
  }

  // Same as plan() but accepts untrusted JSON (LLM output / hand-authored brief),
  // validating it into a StoryBrief first.
  async planFromJSON(input: unknown, options: PlanOptions = {}): Promise<EditPlan> {
    return this.plan(loadStoryBrief(input), options);
  }

  // Advanced selection (Pro): re-flow the cut from an existing curation + the user's edits
  // (exclude/pin/reorder/captions) — deterministic, no LLM call, so the UI previews instantly.
  // Re-applies music scheduling when a track is supplied so the drop stays on the climax.
  replan(curation: Curation, edits: SelectionEdits, options: PlanOptions = {}): EditPlan {
    let edited = applyEdits(curation, edits);
    if (options.music) edited = scheduleToMusic(edited, options.music);
    return this.compose(edited, options);
  }

  // The AI editorial step alone (exposed for inspection, A/B, and the Advanced UI).
  async curate(brief: StoryBrief, options: PlanOptions = {}): Promise<Curation> {
    return this.provider.curate(brief, options);
  }

  // The deterministic compile step alone. Validates the resulting EditPlan so a buggy
  // provider can never produce an un-renderable plan.
  compose(curation: Curation, options: PlanOptions = {}): EditPlan {
    return validateEditPlan(composeEditPlan(curation, options));
  }
}
