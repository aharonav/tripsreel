import { EditPlan, KenBurns, Transition, Role, Energy, CaptionStyle, MediaType, FilmLook } from "./types";

const KB: KenBurns[] = ["zoom_in", "zoom_out", "pan_left", "pan_right", "still"];
const TR: Transition[] = ["hard_cut", "fade", "slide", "boom"];
const RO: Role[] = ["hook", "journey", "peak", "send_off"];
const EN: Energy[] = ["rapid", "high", "warm", "calm"];
const CS: CaptionStyle[] = ["kinetic_pop", "fade", "message"];
const MT: MediaType[] = ["image", "video", "audio"];
const LK: FilmLook[] = ["cinematic", "fun", "nostalgic"];

const inUnit = (v: unknown) => typeof v === "number" && v >= 0 && v <= 1;

/**
 * Validate a plan's SHAPE, and — when a media map is supplied — that every shot it names actually
 * resolves to a file.
 *
 * The mediaMap arm exists because of a real failure (2026-09-23): the picker pinned `staged:<file>`
 * placeholder ids for photos that ingest had not merged yet, so 21 of 36 moments named media that
 * did not exist. Every shape check here passed — `mediaId` was PRESENT on all of them, just
 * pointing at nothing — and the plan sailed through to Remotion, which died two minutes later on
 * `undefined.startsWith(...)`. The user saw "unexpected error" and lost the reel.
 *
 * "Present" is not "resolvable". Pass the media map wherever you have one.
 */
export function validateEditPlan(input: unknown, mediaMap?: Record<string, string>): EditPlan {
  const p = input as EditPlan;
  if (!p || typeof p !== "object") throw new Error("EditPlan must be an object");
  if (!Array.isArray(p.moments) || p.moments.length === 0)
    throw new Error("EditPlan must have at least one moment");
  if (p.template && !LK.includes(p.template)) throw new Error(`invalid template: ${p.template}`);
  for (const [i, m] of p.moments.entries()) {
    if (!m.mediaId) throw new Error(`moment[${i}] missing mediaId`);
    if (!RO.includes(m.role)) throw new Error(`moment[${i}] invalid role: ${m.role}`);
    if (!EN.includes(m.energy)) throw new Error(`moment[${i}] invalid energy: ${m.energy}`);
    if (!KB.includes(m.kenBurns)) throw new Error(`moment[${i}] invalid kenBurns: ${m.kenBurns}`);
    if (!TR.includes(m.transition)) throw new Error(`moment[${i}] invalid transition: ${m.transition}`);
    if (m.caption && !CS.includes(m.caption.style))
      throw new Error(`moment[${i}] invalid caption.style: ${m.caption.style}`);
    if (m.mediaType && !MT.includes(m.mediaType))
      throw new Error(`moment[${i}] invalid mediaType: ${m.mediaType}`);
    if (m.mediaType === "audio")
      throw new Error(`moment[${i}] mediaType "audio" cannot be a visual moment — attach it via natSound`);
    if (m.trimStartSec != null && (typeof m.trimStartSec !== "number" || m.trimStartSec < 0))
      throw new Error(`moment[${i}] invalid trimStartSec: ${m.trimStartSec}`);
    if (m.speed != null && (typeof m.speed !== "number" || m.speed <= 0))
      throw new Error(`moment[${i}] invalid speed: ${m.speed}`);
    if (m.natSound) {
      if (m.natSound.gain != null && !inUnit(m.natSound.gain))
        throw new Error(`moment[${i}] natSound.gain must be 0..1`);
      if (m.natSound.duckMusicTo != null && !inUnit(m.natSound.duckMusicTo))
        throw new Error(`moment[${i}] natSound.duckMusicTo must be 0..1`);
    }
    if (m.zoomFocus) {
      const z = m.zoomFocus;
      if (!inUnit(z.x) || !inUnit(z.y))
        throw new Error(`moment[${i}] zoomFocus.x/y must be 0..1`);
      if (!(z.imgW > 0) || !(z.imgH > 0))
        throw new Error(`moment[${i}] zoomFocus.imgW/imgH must be positive — got ${z.imgW}x${z.imgH}`);
      if (!(z.zoom >= 1))
        throw new Error(`moment[${i}] zoomFocus.zoom must be >= 1 — got ${z.zoom}`);
    }
  }
  if (mediaMap) {
    const dead = p.moments.filter((m) => m.mediaId && !mediaMap[m.mediaId]).map((m) => m.mediaId!);
    if (dead.length)
      throw new Error(`EditPlan names ${dead.length} shot(s) with no media in the map: `
        + dead.slice(0, 6).join(", ") + (dead.length > 6 ? ", …" : ""));
    // NOTE: natSound.mediaId is OPTIONAL — omitted means "use this video moment's own embedded
    // audio", which resolves through the moment, not the map. Only a NAMED id can be dead.
    const deadSound = p.moments
      .filter((m) => m.natSound?.mediaId && !mediaMap[m.natSound.mediaId])
      .map((m) => m.natSound!.mediaId!);
    if (deadSound.length)
      throw new Error(`EditPlan natSound references media not in the map: ${deadSound.join(", ")}`);
  }
  return p;
}

/**
 * Drop every shot whose media cannot be resolved, and say so. Returns the surviving plan.
 *
 * Deliberately lossy rather than fatal: a reel that is two shots shorter is worth having, and the
 * compile downstream re-fits the music around what remains. Run this BEFORE the plan is persisted
 * (plan.ts / select.ts), so the bad shot is gone seconds after it appears instead of killing a
 * 90-second render — then let validateEditPlan assert, with the map, that nothing dead survived.
 */
export function pruneToMediaMap(p: EditPlan, mediaMap: Record<string, string>): EditPlan {
  const dead = p.moments.filter((m) => !!m.mediaId && !mediaMap[m.mediaId]);
  if (!dead.length) return p;
  const moments = p.moments
    .filter((m) => !m.mediaId || !!mediaMap[m.mediaId])
    .map((m) => (m.natSound?.mediaId && !mediaMap[m.natSound.mediaId] ? { ...m, natSound: undefined } : m));
  console.error(`plan: dropped ${dead.length}/${p.moments.length} shot(s) with no media — `
    + dead.slice(0, 6).map((m) => m.mediaId).join(", ") + (dead.length > 6 ? ", …" : ""));
  if (!moments.some((m) => m.mediaId))
    throw new Error("every shot in this plan names media that doesn't exist — nothing to render");
  return { ...p, moments };
}
