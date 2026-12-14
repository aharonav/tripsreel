import { Curation, CuratedMoment } from "./provider";
import { Timeline } from "../ingest/timeline";

// Face coverage (the "everyone in the cut" goal). Given the face analysis (which people
// appear in which photo — see scripts/face_people.py), ensure every significant person gets
// at least one shot in the curation. People the AI already featured are left alone; anyone
// missing gets their best available shot spliced into the journey as a must-include.

export interface PeopleMap {
  people: number;
  byFile: Record<string, number[]>;
  personFiles: Record<string, string[]>;
}

export function applyPeopleCoverage(
  curation: Curation, people: PeopleMap, timeline: Timeline, minShots = 2,
): { curation: Curation; added: number } {
  const fileToId = new Map<string, string>();
  for (const m of timeline.media) if (m.included) fileToId.set(m.file, m.id);

  const idToFile = new Map(timeline.media.map((m) => [m.id, m.file]));
  const inCut = new Set(curation.moments.map((m) => m.mediaId));
  // Trip window from the AI's own picks — only add coverage shots WITHIN it, so we never
  // pull pre-trip planning or post-trip tail photos back in (the edit stays inside the trip).
  const tsById = new Map(timeline.media.map((m) => [m.id, m.timestamp || ""]));
  const picked = curation.moments.map((m) => tsById.get(m.mediaId) || "").filter(Boolean).sort();
  const lo = picked[0] ?? "", hi = picked[picked.length - 1] ?? "￿";
  const inWindow = (id: string) => { const t = tsById.get(id) || ""; return t >= lo && t <= hi; };

  // Everyone who recurs across the trip (skip one-off / background faces).
  const significant = new Set(
    Object.entries(people.personFiles).filter(([, f]) => f.length >= minShots).map(([pid]) => Number(pid)),
  );
  // People the AI's own picks already show.
  const covered = new Set<number>();
  for (const m of curation.moments) {
    const f = idToFile.get(m.mediaId);
    if (f) for (const pid of people.byFile[f] ?? []) covered.add(pid);
  }
  const candidates = [...new Set(timeline.media.filter((m) => m.included && inWindow(m.id)).map((m) => m.file))];

  // GREEDY SET-COVER: repeatedly add the photo bringing in the MOST not-yet-covered people
  // (group shots pull in several at once) until everyone's represented — far fewer shots than
  // one-per-person, so even a short reel features the whole crew (people > scenery).
  const additions: CuratedMoment[] = [];
  while ([...significant].some((p) => !covered.has(p))) {
    let bestFile: string | null = null;
    let bestNew = 0;
    for (const f of candidates) {
      const id = fileToId.get(f);
      if (!id || inCut.has(id)) continue;
      const fresh = (people.byFile[f] ?? []).filter((p) => significant.has(p) && !covered.has(p)).length;
      if (fresh > bestNew) { bestNew = fresh; bestFile = f; }
    }
    if (!bestFile || bestNew === 0) break;
    const id = fileToId.get(bestFile)!;
    additions.push({ mediaId: id, role: "journey", energy: "warm", mustInclude: true });
    inCut.add(id);
    for (const p of people.byFile[bestFile] ?? []) covered.add(p);
  }
  if (!additions.length) return { curation, added: 0 };

  // Splice into the journey body — before the first peak/send-off, so the arc stays intact.
  const moments = [...curation.moments];
  let at = moments.findIndex((m) => m.role === "peak" || m.role === "send_off");
  if (at < 0) at = moments.length;
  moments.splice(at, 0, ...additions);
  return { curation: { ...curation, moments }, added: additions.length };
}
