export type KenBurns = "zoom_in" | "zoom_out" | "pan_left" | "pan_right" | "still";
export type Transition = "hard_cut" | "fade" | "slide";
export type Role = "hook" | "journey" | "peak" | "send_off";
// Energy also drives clip length in BEATS (see compile.ts): rapid=1, high=2, warm=4, calm=6.
export type Energy = "rapid" | "high" | "warm" | "calm";
export type CaptionStyle = "kinetic_pop" | "fade" | "message";

export interface Caption { text: string; style: CaptionStyle; }
export interface Moment {
  mediaId: string; role: Role; energy: Energy;
  kenBurns: KenBurns; transition: Transition;
  caption?: Caption;
  // Deprecated/ignored: cuts now always land on beats (compile consumes integer beats).
  snapToBeat?: boolean;
}
export interface EditPlan {
  title: string; fps: number; width: number; height: number;
  music: string; moments: Moment[];
}
