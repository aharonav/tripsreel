export type KenBurns = "zoom_in" | "zoom_out" | "pan_left" | "pan_right" | "still";
export type Transition = "hard_cut" | "fade" | "slide";
export type Role = "hook" | "journey" | "peak" | "send_off";
export type Energy = "calm" | "warm" | "high";

export interface Caption { text: string; style: "kinetic_pop" | "fade"; }
export interface Moment {
  mediaId: string; role: Role; energy: Energy;
  kenBurns: KenBurns; transition: Transition;
  caption?: Caption; snapToBeat?: boolean;
}
export interface EditPlan {
  title: string; fps: number; width: number; height: number;
  music: string; moments: Moment[];
}
