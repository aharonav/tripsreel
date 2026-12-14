import type { MusicGrammar } from "../story/grammar";

export type KenBurns = "zoom_in" | "zoom_out" | "pan_left" | "pan_right" | "still";
// "boom" = the drop hit: white flash + zoom-punch landing on the beat.
export type Transition = "hard_cut" | "fade" | "slide" | "boom";
export type Role = "hook" | "journey" | "peak" | "send_off";
// Energy also drives clip length in BEATS (see compile.ts): rapid=1, high=2, warm=4, calm=6.
export type Energy = "rapid" | "high" | "warm" | "calm";
export type CaptionStyle = "kinetic_pop" | "fade" | "message";

// What `mediaId` points at. "image" is the default (back-compatible with the still-only
// Phase-0 POC); "video" is a real motion clip; "audio" is only ever referenced from a
// NatSound overlay (a WhatsApp voice note), never a standalone visual moment.
export type MediaType = "image" | "video" | "audio";

// Diegetic / "nat-sound": feature a clip's OWN sound (the group singing happy birthday,
// a toast, laughter) and duck the music bed underneath it. Omit `mediaId` to use a
// video moment's embedded audio; set it to an audio media id (e.g. a voice note) to
// mix that over the shot. The music never disappears — it ducks to `duckMusicTo`.
export interface NatSound {
  mediaId?: string;
  gain?: number;        // 0..1 foreground level (default 1)
  duckMusicTo?: number; // 0..1 music bed level while it plays (default 0.2)
}

export interface Caption {
  text: string; style: CaptionStyle;
  // For style "message": optional WhatsApp-style header/footer.
  sender?: string; time?: string;
}
export interface Moment {
  mediaId: string; role: Role; energy: Energy;
  kenBurns: KenBurns; transition: Transition;
  caption?: Caption;
  // Explicit beat-count override (else derived from energy/role) — for precise drop alignment.
  beats?: number;
  // Explicit duration in frames (overrides beats) — for cuts placed off-grid, e.g. on the snare roll.
  durFrames?: number;
  // Build-up clip: accelerating zoom + shake to build tension into the drop.
  buildup?: boolean;
  // Director mode: a starred shot (boom + punch on its accent, even when it isn't THE drop).
  highlight?: boolean;
  // Bars to hold — set by the director fit; overrides the role cadence in compile.
  holdBars?: number;
  // Crop override for the segment (default: send_off letterboxes, everything else covers).
  fit?: "cover" | "contain";
  // Deprecated/ignored: cuts now always land on beats (compile consumes integer beats).
  snapToBeat?: boolean;

  // Normalized face centroid (0..1) — CSS object-position focal point so the 9:16 cover-crop keeps
  // the people in frame instead of losing an off-centre subject. Default center (0.5, 0.5).
  focusX?: number;
  focusY?: number;

  // TAP-TO-FOCUS: a user-chosen point to center and MAGNIFY — for a subject the AI's own framing
  // (focusX/focusY above) has nothing to say about, because there's no face to detect on a
  // kitesurfer who's a dot on the water. Carries the source photo's real pixel size (baked in at
  // plan time from the timeline) so the renderer's crop math (zoomFocusBox) never needs a second
  // lookup — and never confuses "a fraction of the 9:16 frame" with "a fraction of the photo",
  // which is exactly the bug the first version of this feature had.
  zoomFocus?: { x: number; y: number; imgW: number; imgH: number; zoom: number };
  // Where the faces reach across the photo (0..1 of its width) + the photo's own size. With these
  // the renderer can tell a group the 9:16 crop would cut and PAN across it — see sweepFor.
  faceSpan?: [number, number];
  imgW?: number;
  imgH?: number;

  // ── Media type (default "image") ──────────────────────────────────────────
  mediaType?: MediaType;
  // For video: the in-point (seconds) into the source. The clip still fills a
  // beat-budgeted slot, so playback runs from `trimStartSec` for the slot's length
  // (× `speed`) — every cut stays on a beat. Ignored for images.
  trimStartSec?: number;
  speed?: number;   // video playback rate (default 1)
  mute?: boolean;   // silence a video's own audio (default: muted unless natSound uses it)

  // ── Diegetic audio ────────────────────────────────────────────────────────
  // Feature this shot's own/attached audio over a ducked music bed (see NatSound).
  natSound?: NatSound;
}
export interface EndTitle { title: string; subtitle?: string; url?: string; }

// The visual look/template — drives the render's color grade, vignette, and title styling.
export type FilmLook = "cinematic" | "fun" | "nostalgic";

export interface EditPlan {
  title: string; fps: number; width: number; height: number;
  music: string; moments: Moment[];
  // The chosen template/look (default "cinematic" at render).
  template?: FilmLook;
  // Optional designed cards: opening (prepended) and closing (appended). The
  // closing card's `url` is the viral CTA ("make yours at …").
  openTitle?: EndTitle;
  endTitle?: EndTitle;
  // The group's own sign-off ("next year again 🥂"), written by the user. Rendered as its OWN held
  // shot right after the closing group photo (2 bars, slow push-in), replacing the CTA end-card.
  closingLine?: string;
  // The resolved music layer of the Edit Grammar (docs/edit-grammar.md L3). When present the
  // compiler drives cadence per musical section from it; when absent it uses the legacy bar
  // cadence (back-compat). Invariant 0 (on-beat) holds either way.
  musicGrammar?: MusicGrammar;
  // Small attribution credit shown at the end (CC-BY tracks); undefined for no-attribution licenses.
  musicCredit?: string;
}
