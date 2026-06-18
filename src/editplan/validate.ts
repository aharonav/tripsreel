import { EditPlan, KenBurns, Transition } from "./types";

const KB: KenBurns[] = ["zoom_in", "zoom_out", "pan_left", "pan_right", "still"];
const TR: Transition[] = ["hard_cut", "fade", "slide"];

export function validateEditPlan(input: unknown): EditPlan {
  const p = input as EditPlan;
  if (!p || typeof p !== "object") throw new Error("EditPlan must be an object");
  if (!Array.isArray(p.moments) || p.moments.length === 0)
    throw new Error("EditPlan must have at least one moment");
  for (const [i, m] of p.moments.entries()) {
    if (!m.mediaId) throw new Error(`moment[${i}] missing mediaId`);
    if (!KB.includes(m.kenBurns)) throw new Error(`moment[${i}] invalid kenBurns: ${m.kenBurns}`);
    if (!TR.includes(m.transition)) throw new Error(`moment[${i}] invalid transition: ${m.transition}`);
  }
  return p;
}
