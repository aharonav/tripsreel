// Pure wizard logic — kept out of the React components so it's unit-testable. The
// creation flow (design §6): export instructions → upload → (add photos) → customize →
// preview → unlock → share. Most users skip straight through; the clip is already made by
// the customize step, so land→preview is two taps.
import type { JobState } from "./types";

export const STEPS = ["export", "upload", "add", "customize", "preview", "unlock", "share"] as const;
export type Step = (typeof STEPS)[number];

export function nextStep(s: Step): Step {
  const i = STEPS.indexOf(s);
  return STEPS[Math.min(i + 1, STEPS.length - 1)];
}
export function prevStep(s: Step): Step {
  const i = STEPS.indexOf(s);
  return STEPS[Math.max(i - 1, 0)];
}

// Playful status copy while the pipeline runs (design §6: "Reading your trip…").
export function statusCopy(state: JobState): string {
  switch (state) {
    case "uploaded": return "Unpacking your chat…";
    case "ingested": return "Reading your trip…";
    case "planned": return "Directing your film…";
    case "previewed": return "Your preview is ready!";
    case "paid": return "Rendering in HD…";
    case "rendered": return "Done — enjoy!";
    case "failed": return "Something went wrong. Try again?";
  }
}

// WhatsApp deep link to send the clip back to the group (the viral loop).
export function waShareLink(clipUrl: string, text = "made us a little trip film 🎬"): string {
  return `https://wa.me/?text=${encodeURIComponent(`${text} ${clipUrl}`)}`;
}

// The shareable landing url for a finished clip (carries the "make your own" CTA).
export function clipUrl(origin: string, clipId: string): string {
  return `${origin}/clip/${clipId}`;
}
