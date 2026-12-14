import { FilmLook } from "../editplan/types";

// Per-template visual "look" — the color grade, vignette, and title styling that make the
// three templates (design §7) feel distinct in the rendered film. Pure data; consumed by
// MemoryFilm (grade/vignette overlays) and TitleCard (background + accent). Unit-tested.

export interface Look {
  grade: string;        // CSS color laid over the film as a grade
  gradeOpacity: number; // 0..1
  gradeBlend: "soft-light" | "multiply" | "overlay" | "screen";
  vignette: number;     // 0..1 corner-darkening strength
  titleBg: string;      // title-card background (CSS)
  accent: string;       // accent color (rule, CTA, sender)
}

export const LOOKS: Record<FilmLook, Look> = {
  // Cool, filmic, restrained — the default "trip reel".
  cinematic: {
    grade: "#0a2a4a", gradeOpacity: 0.16, gradeBlend: "soft-light", vignette: 0.35,
    titleBg: "radial-gradient(circle at 50% 40%, #1b2a4a 0%, #0a0f1c 70%, #05070d 100%)",
    accent: "#5ad1b0",
  },
  // Warm, punchy, poppy — bright and energetic.
  fun: {
    grade: "#ff7a18", gradeOpacity: 0.14, gradeBlend: "soft-light", vignette: 0.15,
    titleBg: "radial-gradient(circle at 50% 40%, #ff5a5f 0%, #b3263a 65%, #3d0d18 100%)",
    accent: "#ffd43b",
  },
  // Warm sepia, soft, heavier vignette — a keepsake feel.
  nostalgic: {
    grade: "#7a4a1f", gradeOpacity: 0.22, gradeBlend: "multiply", vignette: 0.5,
    titleBg: "radial-gradient(circle at 50% 40%, #4a3526 0%, #241811 70%, #120b07 100%)",
    accent: "#d9a06b",
  },
};

export function lookFor(template?: FilmLook): Look {
  return LOOKS[template ?? "cinematic"];
}
