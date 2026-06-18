import { EditPlan, KenBurns, Transition, Role, Energy, CaptionStyle } from "./types";

const KB: KenBurns[] = ["zoom_in", "zoom_out", "pan_left", "pan_right", "still"];
const TR: Transition[] = ["hard_cut", "fade", "slide", "boom"];
const RO: Role[] = ["hook", "journey", "peak", "send_off"];
const EN: Energy[] = ["rapid", "high", "warm", "calm"];
const CS: CaptionStyle[] = ["kinetic_pop", "fade", "message"];

export function validateEditPlan(input: unknown): EditPlan {
  const p = input as EditPlan;
  if (!p || typeof p !== "object") throw new Error("EditPlan must be an object");
  if (!Array.isArray(p.moments) || p.moments.length === 0)
    throw new Error("EditPlan must have at least one moment");
  for (const [i, m] of p.moments.entries()) {
    if (!m.mediaId) throw new Error(`moment[${i}] missing mediaId`);
    if (!RO.includes(m.role)) throw new Error(`moment[${i}] invalid role: ${m.role}`);
    if (!EN.includes(m.energy)) throw new Error(`moment[${i}] invalid energy: ${m.energy}`);
    if (!KB.includes(m.kenBurns)) throw new Error(`moment[${i}] invalid kenBurns: ${m.kenBurns}`);
    if (!TR.includes(m.transition)) throw new Error(`moment[${i}] invalid transition: ${m.transition}`);
    if (m.caption && !CS.includes(m.caption.style))
      throw new Error(`moment[${i}] invalid caption.style: ${m.caption.style}`);
  }
  return p;
}
