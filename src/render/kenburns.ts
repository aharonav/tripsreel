import { KenBurns } from "../editplan/types";

const PAN = 60; // px of travel
export function kenBurnsTransform(kind: KenBurns, p: number): { scale: number; x: number; y: number } {
  switch (kind) {
    case "zoom_in": return { scale: 1 + 0.12 * p, x: 0, y: 0 };
    case "zoom_out": return { scale: 1.12 - 0.12 * p, x: 0, y: 0 };
    case "pan_left": return { scale: 1.08, x: -PAN * p, y: 0 };
    case "pan_right": return { scale: 1.08, x: PAN * p, y: 0 };
    case "still": default: return { scale: 1, x: 0, y: 0 };
  }
}
