import { KenBurns, Transition, CaptionStyle } from "../editplan/types";

// The three v1 templates (design spec §7 scope). A template is the encoded *craft* —
// the look that turns a curated moment list into a designed film. The AI picks which
// template fits the vibe; the compiler applies its parameters deterministically.
export type TemplateName = "cinematic" | "fun" | "nostalgic";

export interface Template {
  name: TemplateName;
  // Ken Burns cycle — rotated across consecutive shots for motion variety (§4: nothing
  // sits dead; alternate pan/zoom so two neighbours never share a move).
  kenBurnsCycle: KenBurns[];
  // Transition used for punchy montage shots (high/rapid energy).
  montageTransition: Transition;
  // Transition used for scenic / emotional holds (warm/calm energy).
  scenicTransition: Transition;
  // Caption look for reaction-bubble messages vs. editorial lines.
  messageCaption: CaptionStyle;
  editorialCaption: CaptionStyle;
}

export const TEMPLATES: Record<TemplateName, Template> = {
  // Driving, beat-locked, hard cuts — the default high-energy "trip reel".
  cinematic: {
    name: "cinematic",
    kenBurnsCycle: ["zoom_in", "pan_left", "zoom_out", "pan_right"],
    montageTransition: "hard_cut",
    scenicTransition: "fade",
    messageCaption: "message",
    editorialCaption: "kinetic_pop",
  },
  // Playful and poppy — kinetic captions everywhere, snappy slides.
  fun: {
    name: "fun",
    kenBurnsCycle: ["zoom_in", "zoom_out", "pan_right", "pan_left"],
    montageTransition: "hard_cut",
    scenicTransition: "slide",
    messageCaption: "message",
    editorialCaption: "kinetic_pop",
  },
  // Soft and warm — fades throughout, gentle pans, understated captions.
  nostalgic: {
    name: "nostalgic",
    kenBurnsCycle: ["pan_right", "zoom_in", "pan_left", "zoom_out"],
    montageTransition: "fade",
    scenicTransition: "fade",
    messageCaption: "fade",
    editorialCaption: "fade",
  },
};

// Map the StoryBrief's "music_feel" / vibe onto a template. This is the AI's adaptive
// direction (§3) made deterministic for the default provider.
export function templateForVibe(musicFeel: string | undefined, vibe: string | undefined): TemplateName {
  const hay = `${musicFeel ?? ""} ${vibe ?? ""}`.toLowerCase();
  if (/driving|energetic|hype|upbeat|party|epic/.test(hay)) return "cinematic";
  if (/playful|fun|silly|goofy|quirky/.test(hay)) return "fun";
  if (/nostalg|warm|tender|soft|emotional|mellow|sentimental/.test(hay)) return "nostalgic";
  return "cinematic"; // strong, safe default
}
