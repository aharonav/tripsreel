export type KenBurns = "zoom_in" | "zoom_out" | "pan_left" | "pan_right" | "still";
// "boom" = the drop hit: white flash + zoom-punch landing on the beat.
export type Transition = "hard_cut" | "fade" | "slide" | "boom";
export type Role = "hook" | "journey" | "peak" | "send_off";
// Energy also drives clip length in BEATS (see compile.ts): rapid=1, high=2, warm=4, calm=6.
export type Energy = "rapid" | "high" | "warm" | "calm";
export type CaptionStyle = "kinetic_pop" | "fade" | "message";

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
  // Deprecated/ignored: cuts now always land on beats (compile consumes integer beats).
  snapToBeat?: boolean;
}
export interface EndTitle { title: string; subtitle?: string; url?: string; }
export interface EditPlan {
  title: string; fps: number; width: number; height: number;
  music: string; moments: Moment[];
  // Optional designed cards: opening (prepended) and closing (appended). The
  // closing card's `url` is the viral CTA ("make yours at …").
  openTitle?: EndTitle;
  endTitle?: EndTitle;
}
