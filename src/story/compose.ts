import { EditPlan, Moment, Caption, KenBurns, CaptionStyle } from "../editplan/types";
import { Curation, CuratedMoment } from "./provider";
import { BriefCaption } from "./brief";
import { TEMPLATES, Template } from "./templates";

export interface ComposeOptions {
  fps?: number;
  width?: number;
  height?: number;
  // The group's sign-off. Becomes the film's last shot (its own held card, 2 bars) — see compile.ts.
  closingLine?: string;
  // Guaranteed fallback so EVERY reel ends on a card. Used only when the user typed nothing and the
  // brief tagged no send-off caption (which is Gemini-dependent and often absent). Usually the trip
  // name + year, from plan.ts — a clean bookend to the opener.
  closingFallback?: string;
}

const DEFAULTS = { fps: 30, width: 1080, height: 1920 };

// Craft defaults for nat-sound: feature the clip's own audio at full level and duck
// the music bed well under it so the diegetic moment lands (the birthday song, a toast).
const NAT_SOUND_GAIN = 1;
const NAT_SOUND_DUCK = 0.2;

// ─────────────────────────────────────────────────────────────────────────────
// composeEditPlan — the "engine code" half of the Story Engine (design spec §3).
//
// Takes the AI's editorial Curation (which moments / order / captions / energy) and
// applies the encoded editing-craft rules + the chosen template to produce the exact
// render contract (EditPlan): Ken Burns motion, transitions, the boom on the drop, the
// build-up ramp, caption styling, the closing CTA card. No AI here — deterministic,
// so a fixed Curation always yields a pixel-stable plan.
// ─────────────────────────────────────────────────────────────────────────────
export function composeEditPlan(curation: Curation, options: ComposeOptions = {}): EditPlan {
  const tpl = TEMPLATES[curation.template];
  const fps = options.fps ?? DEFAULTS.fps;

  const moments: Moment[] = curation.moments.map((cm, i) =>
    composeMoment(cm, i, tpl),
  );
  thinCaptions(moments);

  const plan: EditPlan = {
    title: curation.title,
    fps,
    width: options.width ?? DEFAULTS.width,
    height: options.height ?? DEFAULTS.height,
    music: curation.music,
    template: curation.template,   // the look the AI chose → drives the render grade
    moments,
  };
  if (curation.openTitle) plan.openTitle = curation.openTitle;
  if (curation.endTitle) plan.endTitle = curation.endTitle;

  // Every reel gets a closing card. Use the group's typed sign-off when they wrote one; otherwise
  // fall back to their OWN real send-off message from the chat (already in their language) — so the
  // film always ends on a line, never an abrupt cut. When we promote that message to the card, drop
  // it from the last shot so the same words aren't shown twice.
  const typed = options.closingLine?.trim();
  if (typed) {
    plan.closingLine = typed;
  } else {
    // The send-off LINE is a caption tagged role:"send_off" — it may sit on any shot (often the
    // drop), NOT necessarily the send_off-role MOMENT (the group-photo closer carries no caption).
    const soIdx = curation.moments.findIndex((m) => m.caption?.role === "send_off" && m.caption?.text?.trim());
    if (soIdx >= 0) {
      plan.closingLine = curation.moments[soIdx].caption!.text!.trim();
      if (moments[soIdx]?.caption) moments[soIdx] = { ...moments[soIdx], caption: undefined };
    } else if (options.closingFallback?.trim()) {
      // No group sign-off this run — still end on a card (the bookend), never an abrupt cut.
      plan.closingLine = options.closingFallback.trim();
    }
  }
  return plan;
}

// Captions should be a sparse, elegant accent — not a chat bubble slapped on every photo.
// Keep them on the structural beats (opener, the drop, the send-off) plus a few evenly-spread
// highlights, clear the rest, and render the survivors as clean typographic lines (no bubble).
function thinCaptions(moments: Moment[]): void {
  const capped = moments.map((m, i) => (m.caption ? i : -1)).filter((i) => i >= 0);
  if (!capped.length) return;
  // Density dial. The chat writing the captions is the whole differentiator, so under-showing them
  // ("where are the WhatsApp messages?") loses the point. ~1 in 2 shots — plus a floor of 5 — keeps
  // the group's words present without wallpapering every frame. Note the hook's caption is later
  // suppressed by the opener title (MemoryFilm), so aim a little high to leave that visible budget.
  // Tune with CAPTION_EVERY (shots per caption) without a redeploy.
  const every = Number(process.env.CAPTION_EVERY) || 2.0;
  const max = Math.min(9, Math.max(5, Math.round(moments.length / every)));
  const keep = new Set<number>();
  moments.forEach((m, i) => {
    if (m.caption && (m.role === "hook" || m.transition === "boom" || m.role === "send_off")) keep.add(i);
  });
  const others = capped.filter((i) => !keep.has(i));
  const slots = Math.max(0, max - keep.size);
  if (slots && others.length) {
    const step = others.length / slots;
    for (let k = 0; k < slots; k++) keep.add(others[Math.floor(k * step)]);
  }
  // Keep captions SPARSE (cleared the non-survivors above) but preserve their style — reaction
  // lines stay as WhatsApp bubbles, hero lines stay editorial. Sparse, not stripped.
  moments.forEach((m, i) => { if (m.caption && !keep.has(i)) delete m.caption; });
}

function composeMoment(cm: CuratedMoment, index: number, tpl: Template): Moment {
  const isVideo = cm.mediaType === "video";
  const m: Moment = {
    mediaId: cm.mediaId,
    role: cm.role,
    energy: cm.energy,
    // Rotate the Ken Burns cycle so no two consecutive shots share a move (§4 motion).
    // Video carries its own motion, so we hold the frame steady (no pan/zoom).
    kenBurns: isVideo ? "still" : kenBurnsAt(tpl, index),
    transition: transitionFor(cm, tpl),
  };

  // The drop: flash + zoom-punch + confetti, landing on the beat (compile reads
  // transition === "boom"). The build-up is the accelerating ramp into it.
  if ((cm.isDrop || cm.isHighlight) && !isVideo) m.kenBurns = "zoom_in";
  if (cm.isBuildup) m.buildup = true;
  if (cm.isHighlight) m.highlight = true;
  if (cm.holdBars != null) m.holdBars = cm.holdBars;
  if (cm.fit) m.fit = cm.fit;

  // Media-aware render hints.
  if (cm.mediaType && cm.mediaType !== "image") m.mediaType = cm.mediaType;
  if (cm.trimStartSec != null) m.trimStartSec = cm.trimStartSec;
  // Face-aware crop focal point → keeps the people in frame on the 9:16 cover-crop.
  if (cm.focusX != null) m.focusX = cm.focusX;
  if (cm.focusY != null) m.focusY = cm.focusY;
  if (cm.faceSpan) m.faceSpan = cm.faceSpan;
  if (cm.imgW && cm.imgH) { m.imgW = cm.imgW; m.imgH = cm.imgH; }
  // Explicit beat budget from the music scheduler (lands the drop on the drop).
  if (cm.beats != null) m.beats = cm.beats;

  // Diegetic audio: feature this clip's own/attached sound over a ducked music bed.
  if (cm.natSound) {
    m.natSound = {
      mediaId: cm.natSound.mediaId,
      gain: NAT_SOUND_GAIN,
      duckMusicTo: NAT_SOUND_DUCK,
    };
    // A video featured for its own audio must not be muted.
    if (isVideo && !cm.natSound.mediaId) m.mute = false;
  } else if (isVideo) {
    // Montage video plays silent under the music bed by default.
    m.mute = true;
  }

  const caption = composeCaption(cm.caption, cm, tpl);
  if (caption) m.caption = caption;
  return m;
}

function kenBurnsAt(tpl: Template, index: number): KenBurns {
  const cyc = tpl.kenBurnsCycle;
  return cyc[index % cyc.length];
}

function transitionFor(cm: CuratedMoment, tpl: Template) {
  if (cm.isDrop || cm.isHighlight) return "boom" as const;   // every star hits like the drop
  // Hero/scenic holds breathe with the scenic transition; montage shots use the snappy one.
  const scenic = cm.role === "peak" || cm.role === "send_off" || cm.energy === "warm" || cm.energy === "calm";
  return scenic ? tpl.scenicTransition : tpl.montageTransition;
}

// Turn the brief's real chat message into a styled caption. Reaction bubbles (with a
// sender) render in the template's "message" look; editorial lines use its accent look.
function composeCaption(
  brief: BriefCaption | undefined,
  cm: CuratedMoment,
  tpl: Template,
): Caption | undefined {
  if (!brief) return undefined;
  const isBubble = brief.reacted_to || !!brief.sender;
  let style: CaptionStyle = isBubble ? tpl.messageCaption : tpl.editorialCaption;
  // The send-off line is always an editorial accent, not a bubble.
  if (cm.role === "send_off") style = tpl.editorialCaption;

  const caption: Caption = { text: brief.text, style };
  if (style === "message") {
    if (brief.sender) caption.sender = brief.sender;
    if (brief.time) caption.time = brief.time;
  }
  return caption;
}
