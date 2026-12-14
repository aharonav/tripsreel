import { sweepFor } from "../render/kenburns";
import { EditPlan, Moment, Caption, KenBurns, Transition, Energy, EndTitle, MediaType, NatSound } from "./types";
import { BeatInput, isMusicMap, nextAtOrAfter } from "./beatmap";
import type { CadencePattern, SectionKind } from "../story/grammar";

export interface Segment {
  mediaId: string; startFrame: number; durationFrames: number;
  kenBurns: KenBurns; transition: Transition; caption?: Caption;
  boom?: boolean;      // drop hit: flash + zoom-punch + confetti
  buildup?: boolean;   // accelerating zoom + shake into the drop
  title?: EndTitle;    // render a title card instead of a photo
  // Media-aware render hints (default: a still image).
  mediaType?: MediaType;
  trimStartSec?: number; // video in-point
  speed?: number;        // video playback rate
  mute?: boolean;        // silence the video's own audio
  natSound?: NatSound;   // diegetic audio mixed over a ducked music bed
  fit?: "cover" | "contain"; // "contain" = show the whole photo (group closer), no side-crop
  focusX?: number; focusY?: number; // face-aware crop focal point (0..1); default center
  zoomFocus?: { x: number; y: number; imgW: number; imgH: number; zoom: number }; // tap-to-focus
  sweep?: { from: number; to: number; imgW: number; imgH: number }; // pan across a wide group
  closingLine?: string;  // this segment IS the sign-off card (no media) — the film's last shot
}
export interface CompiledFilm {
  fps: number; totalFrames: number; segments: Segment[];
  // Frames over which the renderer fades the music bed at the end so the track RESOLVES
  // (the film ends on a musical boundary, not mid-phrase). Always set.
  musicFadeFrames?: number;
  template?: import("./types").FilmLook; // the visual look (drives the render grade)
  musicCredit?: string;                  // small end-card attribution (CC-BY tracks)
  openTitle?: EndTitle;                  // trip name/date — rendered as an overlay on the opening seconds
  openTitleFrames?: number;              // how long it holds — snapped to a beat (see OPEN_TARGET_SEC)
}

const TITLE_BEATS = 8;   // how long the end title holds
const CLOSING_BEATS = 8; // 2 bars — the group's sign-off holds long enough to land
// The opening title overlay: long enough to READ, and released ON a beat so it resolves with the
// music instead of mid-bar. A fixed beat count can't do this — 8 beats is 3.5s at 137bpm but 6.9s
// at 70bpm — so aim at a reading time and snap to the nearest beat, which works at any tempo.
const OPEN_TARGET_SEC = 3.0;
const OPEN_MIN_BEATS = 2;
const MUSIC_FADE_SEC = 1.5;          // resolve fade at the out-point
const MAX_PHRASE_PULL_SEC = 3.5;     // cap how far a hero cut is stretched to finish a phrase
const MAX_OUTPOINT_EXTEND_SEC = 4;   // cap how far the last shot is held to reach a boundary

// Clip length expressed in BEATS. Because each clip consumes an integer number of
// beats off the real beat grid, EVERY cut lands exactly on a detected beat — and the
// pacing tracks the music's energy (rapid in the drop, long holds in the breakdown).
const BEATS_BY_ENERGY: Record<Energy, number> = { rapid: 1, high: 2, warm: 2, calm: 3 };

function beatsFor(m: Moment): number {
  if (m.role === "hook") return 3;     // opener breathes, but not too long
  if (m.role === "peak") return 6;     // hold the emotional climax
  if (m.role === "send_off") return 6; // hold the closing group shot
  return BEATS_BY_ENERGY[m.energy] ?? 4;
}

// "Hero" cuts (the drop, the opener, the climax, scenic holds) should land on a PHRASE
// boundary so the melodic phrase completes before the picture changes. Rapid/high montage
// shots stay on raw beats for energy.
function isHeroCut(m: Moment): boolean {
  return m.transition === "boom" || m.role === "hook" || m.role === "peak" ||
    m.role === "send_off" || m.energy === "warm" || m.energy === "calm";
}

// Advance beatIdx to the first beat at/after `frame` so subsequent beat-counted cuts stay
// on the grid after a snap.
function syncBeat(beats: number[], fps: number, beatIdx: number, frame: number): number {
  while (beatIdx < beats.length - 1 && Math.round(beats[beatIdx] * fps) < frame) beatIdx++;
  return beatIdx;
}

// Resolve clip boundaries onto actual beat timestamps. Clip 0 starts at frame 0 and ends
// on a beat (absorbing any phase offset); every subsequent cut is on a beat too. When a
// MusicMap with phrase structure is supplied, hero cuts snap to phrase boundaries and the
// film ends on a musical boundary (see §4 "beat sync, not over-sync").

// HARD INVARIANT — every cut lands on the beat grid, no exceptions (critical product
// requirement: "always on the beat"). Snaps any raw end-frame to the nearest beat frame that
// still advances past the cursor. The fastest legal cadence is therefore one cut per beat;
// sub-beat cuts (e.g. an accelerating snare-roll ramp) are quantized up to whole beats.
function onBeat(beats: number[], fps: number, cursorFrame: number, rawEnd: number): number {
  let best = -1;
  let bestDist = Infinity;
  for (let i = 0; i < beats.length; i++) {
    const bf = Math.round(beats[i] * fps);
    if (bf <= cursorFrame) continue;            // must advance
    const dist = Math.abs(bf - rawEnd);
    if (dist <= bestDist) { bestDist = dist; best = bf; }
    else break;                                  // beats ascend → distance only grows now
  }
  return best > cursorFrame ? best : rawEnd;     // fallback: beats exhausted (track tail)
}

// Which musical section a time falls in — derived from the (rebased) drop/build markers +
// position, so it's correct even when section spans aren't windowed. Drives per-section cadence.
function sectionKindAt(music: BeatInput, sec: number, trackSec: number): SectionKind {
  const m = isMusicMap(music) ? music : null;
  if (m?.dropSec != null) {
    if (sec >= m.dropSec) return "chorus";                               // post-drop = high energy
    if (m.buildStartSec != null && sec >= m.buildStartSec) return "build";
  }
  if (sec < trackSec * 0.08) return "intro";
  if (sec > trackSec * 0.90) return "outro";
  return "verse";
}

// One cut's length under a cadence pattern — always a beat/bar/phrase boundary (Invariant 0).
function advanceByCadence(
  cadence: CadencePattern, beats: number[], downbeats: number[] | null,
  phrases: number[] | null, fps: number, cursorFrame: number, maxHoldBars: number,
): number {
  const curSec = cursorFrame / fps + 0.001;
  if (cadence === "phrase_hold") {
    const grid = phrases && phrases.length ? phrases : (downbeats ?? beats);
    let end = Math.round(nextAtOrAfter(grid, curSec) * fps);
    // Clamp to maxHoldBars so a sparse phrase grid can't swallow a whole section (e.g. a 20s
    // single shot in a 30s reel). The cap lands on a downbeat, so it stays on-beat.
    if (downbeats && downbeats.length) {
      let di = 0;
      while (di < downbeats.length && Math.round(downbeats[di] * fps) <= cursorFrame) di++;
      di = Math.min(di + Math.max(1, maxHoldBars) - 1, downbeats.length - 1);
      const cap = Math.round(downbeats[di] * fps);
      if (cap > cursorFrame && cap < end) end = cap;
    }
    return end;
  }
  if (cadence === "downbeat" && downbeats) {
    return Math.round(nextAtOrAfter(downbeats, curSec) * fps);          // one bar
  }
  const n = cadence === "half_bar" ? 2 : 1;                             // on_beat_burst = 1 beat
  let bi = 0;
  while (bi < beats.length && Math.round(beats[bi] * fps) <= cursorFrame) bi++;
  bi = Math.min(bi + n - 1, beats.length - 1);
  return Math.round(beats[bi] * fps);
}

function sweepOf(m: EditPlan["moments"][number]): Segment["sweep"] {
  if (m.zoomFocus || m.buildup || m.role === "send_off" || !m.faceSpan || !m.imgW || !m.imgH) return undefined;
  if (m.mediaType && m.mediaType !== "image") return undefined;
  const w = sweepFor(m.faceSpan, m.imgW, m.imgH);
  return w ? { ...w, imgW: m.imgW, imgH: m.imgH } : undefined;
}

export function compileEditPlan(plan: EditPlan, music: BeatInput): CompiledFilm {
  const fps = plan.fps;
  const beats = isMusicMap(music) ? music.beats : music;
  // Downbeats = bar starts ("the 1"). When present we cut on the bar grid: one shot per bar
  // (1-2-3-4 → switch), holding 2 bars on the opener / climax / closing shot. This is the
  // steady, locked-to-the-music cadence.
  const downbeats = isMusicMap(music) && music.downbeats && music.downbeats.length > 4 ? music.downbeats : null;
  const dropSec = isMusicMap(music) ? music.dropSec : undefined;
  const trackSec = beats[beats.length - 1]; // windowed track length, for section position
  // Phrase grid for hero-cut snapping; out-point grid (phrases preferred, else downbeats).
  const phrases = isMusicMap(music) && music.phraseBoundaries?.length ? music.phraseBoundaries : null;
  const outGrid = phrases ?? (isMusicMap(music) && music.downbeats?.length ? music.downbeats : null);
  if (beats.length < 2) throw new Error("compileEditPlan needs at least 2 beats");
  // ── Pre-drop bar budget ────────────────────────────────────────────────────────────────────
  // When the film has a drop with a known musical timestamp, plan how many BARS each intro shot
  // holds so the whole stretch from 0 to the drop is used: hook 2 bars, everyone else 1, the
  // build-up capped at 2, and any SURPLUS bars spread round-robin across the journey shots. All
  // cuts stay on downbeats, and the pre-boom stretch (below) does the final sub-bar correction so
  // the boom still lands exactly on the drop. Without this, the fixed 1-bar cadence left every
  // spare second to the buildup — one image frozen on screen for ~9s.
  let preDropBars: Map<number, number> | null = null;
  {
    const downbeats0 = isMusicMap(music) && music.downbeats && music.downbeats.length > 4 ? music.downbeats : null;
    const boomIdx = plan.moments.findIndex((m) => m.transition === "boom");
    if (downbeats0 && dropSec != null && boomIdx > 0 && (!plan.musicGrammar || plan.musicGrammar.climaxPattern !== "none")) {
      const barsToDrop = downbeats0.filter((d) => d < dropSec - 0.3).length;   // whole bars before the drop
      // FOUR ON THE FLOOR — every pre-drop shot holds exactly 1 bar, hook included. No surplus
      // distribution: earlier versions spread spare bars across the intro (uniform 2-bar holds,
      // then a 3-bar hook) and every variant read as "not on the beat". The window is now SIZED so
      // the drop arrives at preDropShots x 1 bar (see fitCurationToMusic); whatever small residual
      // remains lands on the ramp via the pre-boom stretch, which the scheduler caps.
      const budget = new Map<number, number>();
      for (let i = 0; i < boomIdx; i++) budget.set(i, plan.moments[i].holdBars ?? 1);
      preDropBars = budget;
    }
  }

  const segments: Segment[] = [];
  let cursorFrame = 0;
  let beatIdx = 0;

  // The window (fitCurationToMusic) is already sized to fit every shot at its full bar hold plus the
  // appended card, so shots don't need a reserved ceiling — they simply can't advance past the grid.
  const bodyCeil = beats.length - 1;

  // NOTE: the opener title is NOT a prepended card (that would delay the hook and hurt retention on
  // social). It's carried on the CompiledFilm and rendered as a transparent OVERLAY on the opening
  // seconds — the strongest shot still plays from frame 1, with the trip name fading over it.

  for (let mi = 0; mi < plan.moments.length; mi++) {
    const m = plan.moments[mi];
    let endFrame: number;
    if (m.durFrames != null) {
      // Explicit duration (e.g. build-up cuts placed on the accelerating snare roll).
      endFrame = cursorFrame + m.durFrames;
      // Re-sync the beat cursor to the first grid beat at/after this frame so the
      // following beat-counted cuts stay on the kick grid.
      beatIdx = syncBeat(beats, fps, beatIdx, endFrame);
    } else if (downbeats) {
      const next = plan.moments[mi + 1];
      const mg = plan.musicGrammar;
      const climaxOn = !mg || mg.climaxPattern !== "none"; // lofi/cinematic don't punch a drop
      // Nearest downbeat to the drop (the drop rarely sits exactly on a bar) — so the climax
      // lands ON the drop, not up to a bar late.
      let dbAtDrop = -1;
      if (dropSec != null) {
        let bd = Infinity;
        for (const d of downbeats) {
          const dist = Math.abs(d - dropSec);
          if (dist < bd) { bd = dist; dbAtDrop = Math.round(d * fps); } else if (d > dropSec) break;
        }
      }
      if (next && next.transition === "boom" && climaxOn && dbAtDrop > cursorFrame) {
        // Build-up ramp (ramp_hit): stretch the shot before the drop so the climax lands EXACTLY
        // on the musical drop (its downbeat). NOTE: the boom starts where this shot ends, so this
        // stretch may NOT be capped here — cutting early would fire the boom before the musical
        // drop. Keeping the ramp short is the SCHEDULER's job (schedule.ts caps buildupBeats and
        // gives surplus time to the journey shots before it); this is only the final beat-snap.
        endFrame = dbAtDrop;
      } else if (preDropBars?.has(mi)) {
        // Pre-drop pacing: advance a planned number of BARS (cuts stay on the "1" — an earlier
        // attempt advanced raw scheduler beats and every cut landed mid-bar, which is what "the
        // beat is totally off" feels like). The bar budget spreads the time to the musical drop
        // across ALL the intro shots with the ramp capped at 2 bars, instead of the old fixed
        // 1-bar cadence that dumped every spare second onto the buildup (one image held ~9s).
        const bars = preDropBars.get(mi)!;
        let di = 0;
        while (di < downbeats.length && Math.round(downbeats[di] * fps) <= cursorFrame + 1) di++;
        di = Math.min(di + bars - 1, downbeats.length - 1);
        endFrame = Math.round(downbeats[di] * fps);
      } else if (m.holdBars != null) {
        // Director mode: the fit already decided how many bars this shot holds (one, or two to
        // land the next star on its accent). Advance exactly that many bar starts.
        let di = 0;
        while (di < downbeats.length && Math.round(downbeats[di] * fps) <= cursorFrame + 1) di++;
        di = Math.min(di + m.holdBars - 1, downbeats.length - 1);
        endFrame = Math.round(downbeats[di] * fps);
      } else if (mg) {
        // Grammar-driven: the cadence depends on the musical SECTION this cut falls in
        // (phrase-hold intros, downbeat verses, on-beat-burst choruses…). All on-beat.
        const sec = sectionKindAt(music, cursorFrame / fps, trackSec);
        endFrame = advanceByCadence(mg.cadenceBySection[sec], beats, downbeats, phrases, fps, cursorFrame, mg.maxHoldBars ?? 4);
      } else {
        // Legacy bar cadence (back-compat for callers without a grammar): one bar, 2 for ends.
        const bars = m.holdBars ?? ((m.role === "hook" || m.role === "peak" || m.role === "send_off") ? 2 : 1);
        let di = 0;
        while (di < downbeats.length && Math.round(downbeats[di] * fps) <= cursorFrame + 1) di++;
        di = Math.min(di + bars - 1, downbeats.length - 1);
        endFrame = Math.round(downbeats[di] * fps);
      }
    } else {
      beatIdx = Math.min(beatIdx + (m.beats ?? beatsFor(m)), bodyCeil);
      endFrame = Math.round(beats[beatIdx] * fps);
      // Phrase-aware snap: stretch a hero cut to the next phrase boundary so the melodic
      // phrase ("ditty") finishes before we cut — but only within a sane cap. Skipped when
      // the scheduler set an explicit beat budget (m.beats), which must be honored exactly
      // so the drop lands on the drop.
      if (phrases && isHeroCut(m) && m.beats == null) {
        const phFrame = Math.round(nextAtOrAfter(phrases, endFrame / fps) * fps);
        if (phFrame > endFrame && phFrame - endFrame <= MAX_PHRASE_PULL_SEC * fps) {
          endFrame = phFrame;
          beatIdx = syncBeat(beats, fps, beatIdx, endFrame);
        }
      }
    }
    // Never let an earlier cut (or a phrase snap) run into the closer's reserved tail.
    const ceilFrame = Math.round(beats[bodyCeil] * fps);
    if (endFrame > ceilFrame) { endFrame = ceilFrame; beatIdx = syncBeat(beats, fps, beatIdx, endFrame); }
    // HARD INVARIANT: lock every cut to the beat grid before emitting it.
    endFrame = onBeat(beats, fps, cursorFrame, endFrame);
    beatIdx = syncBeat(beats, fps, beatIdx, endFrame);
    const durationFrames = endFrame - cursorFrame;
    if (durationFrames <= 0) continue; // ran past the end of the track; skip extras
    segments.push({
      mediaId: m.mediaId, startFrame: cursorFrame, durationFrames,
      kenBurns: m.kenBurns, transition: m.transition, caption: m.caption,
      boom: m.transition === "boom", buildup: m.buildup,
      mediaType: m.mediaType, trimStartSec: m.trimStartSec, speed: m.speed,
      mute: m.mute, natSound: m.natSound,
      // The group-photo closer shows the WHOLE frame so nobody is cropped out of a landscape shot.
      fit: m.fit ?? (m.role === "send_off" ? "contain" : undefined),
      focusX: m.focusX, focusY: m.focusY, zoomFocus: m.zoomFocus,
      // A group wider than the frame pans end to end. The user's own tap-to-focus wins, the closer
      // already shows the whole photo, and the build-up keeps its push-in into the drop.
      sweep: sweepOf(m),
    });
    cursorFrame = endFrame;
  }
  if (segments.length === 0) throw new Error("compileEditPlan produced no segments (track too short for the beat budget)");

  // SAFETY NET (bar-cadence path only) — no stutter cuts. When we cut on the bar grid, alignment
  // rounding near the drop can leave one body shot far shorter than a bar (a ~0.5s flash the eye
  // reads as a glitch / "out of beat"). Fold that shot's time into the previous segment (which holds
  // a touch longer, still ending on a beat) rather than flash it. Only runs on the bar cadence — the
  // pure-beat / grammar paths use 1-beat cuts intentionally. Never touches the drop or its ramp.
  if (downbeats && !plan.musicGrammar) {
    const stutterFrames = Math.round(0.6 * (downbeats[1] - downbeats[0]) * fps);
    for (let i = segments.length - 1; i > 0; i--) {
      const s = segments[i];
      if (s.boom || s.buildup) continue;                     // the drop + its ramp are meant to be tight
      if (s.durationFrames < stutterFrames) {
        segments[i - 1].durationFrames += s.durationFrames;  // previous absorbs the time (stays on-beat)
        segments.splice(i, 1);
      }
    }
  }

  // The group's sign-off lands as its OWN shot, right after the closing group photo — held for two
  // bars with a slow push-in, so it reads like the last frame of a film. It stands in for the CTA
  // end-card (the film ends on the group's words, not a URL).
  if (plan.closingLine) {
    beatIdx = Math.min(beatIdx + CLOSING_BEATS, beats.length - 1);
    const endFrame = Math.round(beats[beatIdx] * fps);
    const durationFrames = Math.max(fps * 2, endFrame - cursorFrame);
    segments.push({
      mediaId: "", startFrame: cursorFrame, durationFrames,
      kenBurns: "zoom_in", transition: "fade", closingLine: plan.closingLine,
      title: plan.endTitle,   // not drawn as a card — only its url, as the brand footer under the line
    });
    cursorFrame += durationFrames;
  }

  // Append a designed end-title card (held), if requested — skipped when the group wrote their own
  // sign-off, which is a better ending than our CTA card.
  if (plan.endTitle && !plan.closingLine) {
    beatIdx = Math.min(beatIdx + TITLE_BEATS, beats.length - 1);
    const endFrame = Math.round(beats[beatIdx] * fps);
    const durationFrames = Math.max(fps * 2, endFrame - cursorFrame); // at least 2s even if beats run out
    segments.push({
      mediaId: "", startFrame: cursorFrame, durationFrames,
      kenBurns: "still", transition: "fade", title: plan.endTitle,
    });
    cursorFrame += durationFrames;
  }

  // Musical out-point: hold the final shot a touch so the film ENDS on a phrase/downbeat
  // boundary (the melody resolves rather than stopping mid-phrase), then fade the bed.
  if (outGrid) {
    const snapFrame = Math.round(nextAtOrAfter(outGrid, cursorFrame / fps) * fps);
    if (snapFrame > cursorFrame && snapFrame - cursorFrame <= MAX_OUTPOINT_EXTEND_SEC * fps) {
      const last = segments[segments.length - 1];
      last.durationFrames += snapFrame - cursorFrame;
      cursorFrame = snapFrame;
    }
  }

  const last = segments[segments.length - 1];
  const totalFrames = last.startFrame + last.durationFrames;
  // Snap the opening title's hold to whichever beat sits closest to a comfortable reading time, so
  // it releases WITH the music at any tempo. It's an overlay on the first shots, not a card, so a
  // longer hold costs the reel no runtime — it only keeps the title up over more of the opening.
  let openTitleFrames: number | undefined;
  if (plan.openTitle) {
    const t0 = beats[0];
    let bi = OPEN_MIN_BEATS;
    for (let i = OPEN_MIN_BEATS; i < beats.length; i++) {
      if (Math.abs(beats[i] - t0 - OPEN_TARGET_SEC) <= Math.abs(beats[bi] - t0 - OPEN_TARGET_SEC)) bi = i;
      else break;   // beats are ascending — once we start moving away, we've passed the closest
    }
    openTitleFrames = Math.min(Math.round((beats[bi] - t0) * fps), totalFrames);
  }

  return {
    fps, totalFrames, segments, template: plan.template,
    musicFadeFrames: Math.min(Math.round(MUSIC_FADE_SEC * fps), totalFrames),
    musicCredit: plan.musicCredit,
    openTitle: plan.openTitle,
    openTitleFrames,
  };
}
