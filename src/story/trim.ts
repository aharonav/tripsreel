import { Curation, CuratedMoment } from "./provider";

// Trim a FULL curation down to a target shot count for a given reel length. Shared by the initial
// plan (plan.ts) and the re-roll / length-change (select.ts) so both pick consistently:
//   • keep the narrative spine (hook, build-up, drop, group-photo closer) and EVERY coverage
//     shot (mustInclude) — the whole crew survives;
//   • fill the remaining slots with PEOPLE shots first, scenery only if room remains
//     (people > views for a memory film);
//   • the chosen shots are returned in chronological order with the closer held last.
// Returns the curation unchanged (just re-marking the build-up) when it already fits.
// What makes a shot worth a slot, in the order that matters for a memory film:
//   a photo the user just added  >  the group's own words  >  a funny moment  >  people (groups
//   best)  >  a view with nobody in it.
// Coverage ("everyone appears at least once") is applied earlier, in story/coverage.ts — it decides
// WHICH shots are must-include; this decides which of them survive when they outnumber the slots.
export function rank(m: CuratedMoment): number {
  let s = 0;
  if (m.userPick) s += 1000;                          // they chose it themselves — it belongs
  // PEOPLE dominate. A memory film is about the group, and the shots that draw the most chat are
  // often novelties — a decorated mug, a plate of food, a grasshopper. Weighting captions too
  // heavily put exactly those in the cut, because odd photos are what people comment on.
  s += Math.min(6, m.peopleCount ?? 1) * 100;         // group of 5 = 500, solo = 100, nobody = 0
  // The chat writing the captions is the PRODUCT — a captioned shot must outrank the fairness
  // repeat-penalty (captioned shots feature the most-photographed people, which is exactly why they
  // have captions; at +150 the penalty ate them and reels shipped with almost no messages).
  if (m.caption?.text) s += 300;
  if (m.funny) s += 100;                              // they laughed at this one
  return s;
}

// A "group shot" for pacing purposes. Face detection UNDER-counts badly (it found faces in only 70
// of 264 photos on a real trip), so 3+ detected faces means it's certainly a crowd — and there are
// more of them in the cut than this number suggests.
const GROUP_MIN_PEOPLE = 3;
// How many crowd shots a reel can carry before it stops feeling like a story. Group photos all read
// the same on screen — a wall of dinner tables — so they need a hard ceiling even though they score
// highest. ~2 for a 30s cut, scaling with length.
export const groupCapFor = (shots: number) => Math.max(2, Math.round(shots / 6));

// A shot is ~one bar. Declared here (not beside shotsForSeconds below) because MAX_REEL_SHOTS uses
// it — a const can't be read before its declaration is evaluated.
export const DEFAULT_BAR_SEC = 2.5;

// Instagram Reels won't accept a video over 90 seconds, and a reel that can't be posted has failed
// at its job — so that platform limit is the product limit. At ~2.5s a shot that's ~36 shots.
export const MAX_REEL_SEC = 90;
export const MAX_REEL_SHOTS = Math.round(MAX_REEL_SEC / DEFAULT_BAR_SEC);

// SAME-SCENE DEDUP, time-independent. The burst dedup only compares shots within 150s, so the same
// photo shared TWICE in the chat hours apart (real case: 12:50 and 16:00, pixel-identical) reached
// both the strip and the cut. Perceptual hashing is only safe at a very tight distance — MEASURED
// on a real 162-photo trip: population median distance 8; inside a 43-shot cut exactly 1 pair at
// distance 0 (the true duplicate), 2 at ≤1, but 11 at ≤2 (false positives). So: ≤1 only. The
// earlier ≤10 attempt collapsed a 32-shot cut to 3 — the threshold was wrong, not the idea.
export const PHASH_DUP_MAX = 1;

// A dHash is only meaningful when it carries INFORMATION. On smooth, low-texture photos (sky,
// sea, a dark night shot) adjacent pixels compare equal and the hash collapses toward all-zeros —
// MEASURED on a real trip: 9 photos shared an identical all-zero hash and 48 of 227 had ≤4
// minority bits. At distance ≤1 those all look like duplicates of each other, so the birthday
// CAKE was hidden as a "duplicate" of a moon shot. Known TRUE duplicate pairs carry 6 and 12
// minority bits, so 6 is the floor: below it the hash says nothing and must never dedup.
const PHASH_MIN_INFO = 6;
export function usablePhash(p?: string): p is string {
  if (!p || p.length < 16) return false;
  let ones = 0;
  for (const c of p) if (c === "1") ones++;
  return Math.min(ones, p.length - ones) >= PHASH_MIN_INFO;
}

export function hammingLE(a: string, b: string, max: number): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && ++d > max) return false;
  return true;
}

// Collapse repeats of the SAME SCENE (the identical photo shared twice in the chat, or pinned once
// and AI-picked once). Runs before anything else so EVERY path is covered — including the "it all
// fits, ship it" early return, which is how a duplicate reached a 42-shot reel. Within a duplicate
// group the survivor is, in order: the drop/spine, then a user pick, then the first occurrence —
// so collapsing never costs the reel its climax or a deliberate choice.
export function dedupeScenes(moments: CuratedMoment[]): CuratedMoment[] {
  const groups: { phash: string; best: CuratedMoment }[] = [];
  const loose: CuratedMoment[] = [];
  const weight = (m: CuratedMoment) => (m.isDrop || m.isBuildup || m.role === "hook" || m.role === "send_off" ? 3 : m.userPick ? 2 : 1);
  for (const m of moments) {
    if (!usablePhash(m.phash)) { loose.push(m); continue; }   // uninformative hash → never dedup
    const g = groups.find((x) => hammingLE(x.phash, m.phash!, PHASH_DUP_MAX));
    if (!g) { groups.push({ phash: m.phash, best: m }); continue; }
    if (weight(m) > weight(g.best)) g.best = m;
  }
  const survivors = new Set([...groups.map((g) => g.best.mediaId), ...loose.map((m) => m.mediaId)]);
  return moments.filter((m) => survivors.has(m.mediaId));
}

export function trimCuration(curation: Curation, targetShots: number, tsOf: Map<string, string>): Curation {
  const deduped = dedupeScenes(curation.moments);
  if (deduped.length !== curation.moments.length) {
    console.error(`same-scene dedup: ${curation.moments.length - deduped.length} repeated shot(s) collapsed`);
  }
  curation = { ...curation, moments: deduped };

  // The user's OWN shots are ADDITIVE, never competitive. A photo they uploaded or pinned does not
  // take a slot from the AI's selection — the reel simply runs longer. So the budget applies to the
  // AI pool only, and the user's picks are unioned on top.
  const userPicks = curation.moments.filter((m) => m.userPick);
  const aiPool = curation.moments.filter((m) => !m.userPick);

  const keep = new Set(userPicks.map((m) => m.mediaId));
  // Everything fits — order it and go.
  if (aiPool.length <= targetShots) return markBuildup(chronological(curation, tsOf));

  const peopleN = (m: CuratedMoment) => m.peopleCount ?? 1; // baked at plan time; default → treat as people
  // Crowd-shot budget. The ranking scores people highest, which without a ceiling filled the reel
  // with near-identical group photos. The closing group shot is part of the spine and counts against
  // this, so a 30s reel gets the closer plus about one more.
  const groupCap = groupCapFor(targetShots);
  let groups = 0;
  const isGroup = (m: CuratedMoment) => peopleN(m) >= GROUP_MIN_PEOPLE;
  // Don't show the SAME person in two SOLO close-ups — the "why is Dany on screen twice?" artifact.
  // A solo shot features exactly one detected person; once that person has had a solo, another solo
  // of them is a repeat, not a new moment. Group shots (2+ people) are exempt: different combinations
  // of the crew are genuinely different moments.
  const soloOf = (m: CuratedMoment) => (m.people?.length === 1 ? m.people[0] : undefined);
  const soloSeen = new Set<number>();
  // HARD combo rule: the exact same person COMPOSITION never appears twice in one cut — "Danny",
  // "Danny+wife", or the same six around a dinner table. Pixel hashing can't catch a scene repeated
  // days apart (measured: those pairs sit at the population MEDIAN distance), but the face-set can:
  // five near-identical dinner shots that ended a 90s reel all carried the same detected crew. A
  // different subset of people is a different moment and still passes.
  const comboOf = (m: CuratedMoment) => {
    const pp = m.people ?? [];
    return pp.length >= 1 ? [...pp].sort((a, b) => a - b).join(",") : undefined;
  };
  const combosSeen = new Set<string>();
  const isRepeatSolo = (m: CuratedMoment) => {
    const c = comboOf(m);
    return c !== undefined && combosSeen.has(c);
  };

  // SAME-SCENE DEDUP, time-independent. The burst dedup only compares shots within 150s, so the
  // same photo shared TWICE in the chat hours apart (a real case: 12:50 and 16:00, pixel-identical)
  // sailed into the cut and the reel showed it twice. Perceptual hashing is only safe at a very
  // tight distance — MEASURED on a real 162-photo trip: the population median distance is 8, and
  // inside a 43-shot cut there was exactly 1 pair at distance 0 (the true duplicate) and 2 at ≤1,
  // but 11 at ≤2 (false positives). So: distance ≤ 1 only. This is why the earlier ≤10 attempt
  // collapsed a 32-shot cut to 3 — the threshold, not the idea, was wrong.
  const phashesSeen: string[] = [];
  const isSameScene = (m: CuratedMoment) =>
    usablePhash(m.phash) && phashesSeen.some((h) => hammingLE(h, m.phash!, PHASH_DUP_MAX));

  // FAIRNESS — spread the reel across the WHOLE crew, don't orbit one couple. The plain ranking
  // scores people highest, so the most-photographed / most-captioned person (and their partner) win
  // slot after slot: "Danny, Danny + wife, Danny + wife…". We track how many times each face is
  // already in the cut and score a candidate UP for the new faces it introduces, DOWN for faces
  // already shown. Coverage still guarantees everyone appears once; this stops anyone dominating.
  const personSeen = new Map<number, number>();
  const registerPeople = (m: CuratedMoment) => { for (const p of m.people ?? []) personSeen.set(p, (personSeen.get(p) ?? 0) + 1); };
  const NEW_FACE_BONUS = 90;   // reward a shot that brings someone we haven't shown yet
  const REPEAT_PENALTY = 130;  // and dock it for each prior appearance of the faces it repeats
  const fairScore = (m: CuratedMoment) => {
    let newF = 0, repeat = 0;
    for (const p of m.people ?? []) { const c = personSeen.get(p) ?? 0; if (c === 0) newF++; else repeat += c; }
    return rank(m) + newF * NEW_FACE_BONUS - repeat * REPEAT_PENALTY;
  };

  const admit = (m: CuratedMoment) => {
    if (isRepeatSolo(m)) return false;
    if (isSameScene(m)) return false;   // the same photo, shared twice in the chat
    if (isGroup(m)) { if (groups >= groupCap) return false; groups++; }
    const p = soloOf(m); if (p !== undefined) soloSeen.add(p);
    const c = comboOf(m); if (c !== undefined) combosSeen.add(c);
    if (m.phash) phashesSeen.push(m.phash);
    registerPeople(m);
    return true;
  };
  // The story spine is non-negotiable — without these there's no arc.
  const spine = (m: CuratedMoment) =>
    !!m.isDrop || !!m.isBuildup || m.role === "send_off" || m.role === "hook";
  // AI gets its target, the user's picks sit on top — but the TOTAL is capped at a postable length.
  // Past the cap the AI's shots give way, never the user's: they chose those deliberately, so the
  // reel keeps them and sheds algorithmic picks instead. If the user's own picks alone exceed the
  // cap we keep every one of them and let the reel run long — silently deleting what someone asked
  // for would be worse than a reel they have to trim themselves (the editor warns them).
  const budget = Math.min(targetShots + keep.size, Math.max(keep.size, MAX_REEL_SHOTS));
  // The spine (and the user's own picks) go in unconditionally, but they still CLAIM their person &
  // group budget, so nothing later repeats the opener's face or over-fills group shots.
  for (const m of [...userPicks, ...aiPool.filter(spine)]) {
    if (isGroup(m)) groups++;
    const p = soloOf(m); if (p !== undefined) soloSeen.add(p);
    const c = comboOf(m); if (c !== undefined) combosSeen.add(c);
    if (m.phash) phashesSeen.push(m.phash);
    registerPeople(m);   // the opener/closer/drop faces count toward fairness too
  }
  for (const m of aiPool.filter(spine)) keep.add(m.mediaId);

  const take = (pool: CuratedMoment[]) => {
    for (const m of pool) {
      if (keep.size >= budget) return;
      if (!admit(m)) continue;   // crowd-shot budget spent — leave room for other kinds of moment
      keep.add(m.mediaId);
    }
  };

  // Must-includes (face coverage + the brief's crowd favourites) used to be kept UNCONDITIONALLY,
  // which on a real trip meant ~9 of 11 slots were spoken for before any quality test ran — that's
  // how a grasshopper and a tray of eggplants got into a 30s reel while captioned shots were
  // dropped. They now COMPETE, best first. And a favourite with NOBODY IN IT waits behind real
  // people shots: "crowd favourite" comes from chat reactions, and groups react to novelties.
  const musts = aiPool.filter((m) => !spine(m) && m.mustInclude);
  // GREEDY by fairScore, not a static sort — the score changes as each face is added, so we re-pick
  // the best remaining every time. This is what actually spreads the crew: after the couple's first
  // shot, their repeat shots score low and someone new wins the slot.
  const takeFair = (pool: CuratedMoment[]) => {
    const remaining = pool.filter((m) => !keep.has(m.mediaId));
    while (keep.size < budget) {
      let best: CuratedMoment | undefined, bestScore = -Infinity;
      for (const m of remaining) {
        if (keep.has(m.mediaId)) continue;
        if (isRepeatSolo(m)) continue;
        if (isSameScene(m)) continue;                    // same photo already in the cut
        if (isGroup(m) && groups >= groupCap) continue;
        const s = fairScore(m);
        if (s > bestScore) { bestScore = s; best = m; }
      }
      if (!best) return;
      admit(best); keep.add(best.mediaId);
    }
  };
  // FORCE only the musts that bring someone NEW (real coverage — "everyone appears once"). A must
  // that's a crowd FAVOURITE of an already-shown face (Danny+wife draw reactions, so their photos get
  // tagged must-include) is NOT forced — it competes in the fair fill below, where it loses to a
  // fresh face. This is what stopped "Danny, Danny+wife, Danny+wife" repeating.
  const bringsNewFace = (m: CuratedMoment) => (m.people ?? []).some((p) => !personSeen.has(p));
  takeFair(musts.filter((m) => peopleN(m) > 0 && bringsNewFace(m)));

  // Fill the rest with an even spread ACROSS THE TRIP (so every day is represented), choosing the
  // FAIREST shot near each step (best fairScore) rather than the highest raw rank.
  const spreadFill = (pool: CuratedMoment[]) => {
    const slots = budget - keep.size;
    if (slots <= 0 || pool.length === 0) return;
    const step = pool.length / slots;
    for (let k = 0; keep.size < budget && k < pool.length; k += Math.max(1, step)) {
      const from = Math.floor(k), to = Math.min(pool.length, Math.floor(k + Math.max(1, step)));
      let best: CuratedMoment | undefined, bestScore = -Infinity;
      for (let i = from; i < to; i++) {
        const c = pool[i];
        if (keep.has(c.mediaId)) continue;
        if (isGroup(c) && groups >= groupCap) continue;
        if (isRepeatSolo(c)) continue;                  // don't repeat a face already shown solo
        if (isSameScene(c)) continue;                   // nor the same photo shared twice
        const s = fairScore(c);
        if (s > bestScore) { bestScore = s; best = c; }
      }
      if (!best) continue;
      admit(best);
      keep.add(best.mediaId);
    }
  };
  const rest = () => aiPool.filter((m) => !keep.has(m.mediaId));
  spreadFill(rest().filter((m) => peopleN(m) > 0));   // people shots first
  take(musts.filter((m) => peopleN(m) === 0));        // then people-less favourites
  spreadFill(rest().filter((m) => peopleN(m) === 0)); // scenery only if room remains

  // ── CAPTION QUOTA ─────────────────────────────────────────────────────────────────────────
  // The chat writing the captions is the product's differentiator, and score-tuning alone kept
  // losing them: captioned shots feature the most-photographed faces (that's WHY they drew chat),
  // so the fairness penalty ate them and reels shipped with 2-3 messages. So enforce a floor
  // directly: if the cut carries fewer captioned shots than the pool can supply (up to ~1 in 3),
  // swap the weakest uncaptioned journey shots for the strongest captioned ones. The combo rule
  // still applies — a captioned repeat of the same 1-2 person composition stays out.
  {
    const kept = () => aiPool.filter((m) => keep.has(m.mediaId));
    const hasCap = (m: CuratedMoment) => !!m.caption?.text;
    const capAvail = aiPool.filter(hasCap).length;
    const capTarget = Math.min(Math.max(3, Math.round(targetShots / 3)), capAvail);
    let guard = 12;
    while (kept().filter(hasCap).length < capTarget && guard-- > 0) {
      // Rebuild combo state from the CURRENT cut so swaps can't reintroduce a repeated pair.
      const combosNow = new Map<string, number>();
      for (const m of kept()) { const c = comboOf(m); if (c) combosNow.set(c, (combosNow.get(c) ?? 0) + 1); }
      // Rebuild the phash guard from the CURRENT cut too, so a swap can't reintroduce a
      // duplicate scene (the same photo shared twice) through the caption door.
      const phashNow = kept().map((m) => m.phash).filter(Boolean) as string[];
      const candidate = aiPool
        .filter((m) => !keep.has(m.mediaId) && hasCap(m))
        .filter((m) => { const c = comboOf(m); return !c || !combosNow.has(c); })
        .filter((m) => !usablePhash(m.phash) || !phashNow.some((h) => hammingLE(h, m.phash!, PHASH_DUP_MAX)))
        .sort((a, b) => rank(b) - rank(a))[0];
      const victim = kept()
        .filter((m) => !spine(m) && !m.userPick && !hasCap(m))
        .sort((a, b) => rank(a) - rank(b))[0];
      if (!candidate || !victim) break;
      keep.delete(victim.mediaId);
      keep.add(candidate.mediaId);
    }
  }

  return markBuildup(chronological({ ...curation, moments: curation.moments.filter((m) => keep.has(m.mediaId)) }, tsOf));
}

// Tell the trip in time order, with the group-photo closer always held last. Moments with no
// timestamp keep their relative position (stable) rather than being flung to the front.
function chronological(curation: Curation, tsOf: Map<string, string>): Curation {
  const pos = new Map(curation.moments.map((m, i) => [m.mediaId, i]));
  const key = (m: CuratedMoment) => tsOf.get(m.mediaId) || "";
  const send = curation.moments.filter((m) => m.role === "send_off");
  // Ids are stable HASHES now, so they carry no order. The filename does: WhatsApp numbers each
  // shared photo (…-WA0024, …-WA0026), which is chat arrival order and tracks capture order.
  const nameKey = (m: CuratedMoment) => m.file ?? "";
  const body = curation.moments.filter((m) => m.role !== "send_off").sort((a, b) => {
    const ka = key(a), kb = key(b);
    if (!ka || !kb) return (pos.get(a.mediaId) ?? 0) - (pos.get(b.mediaId) ?? 0);
    // Same timestamp = a WhatsApp batch share (EXIF is stripped, so many photos land on one message
    // time). Break the tie by numeric id — chat arrival order, which tracks capture order far better
    // than whatever order the trim visited them in.
    return ka.localeCompare(kb) || nameKey(a).localeCompare(nameKey(b)) || (pos.get(a.mediaId) ?? 0) - (pos.get(b.mediaId) ?? 0);
  });
  return { ...curation, moments: [...body, ...send] };
}

// The shot right before the drop is the build-up ramp (so the raise-up lands ON the drop).
export function markBuildup(c: Curation): Curation {
  const d = c.moments.findIndex((m) => m.isDrop);
  return d >= 0 ? { ...c, moments: c.moments.map((m, i) => ({ ...m, isBuildup: i === d - 1 })) } : c;
}

// Shots for a reel length, at ~1 bar per shot. The bar length depends on the TRACK: 240/bpm, which
// across our catalog (70–137 bpm) ranges 1.76s–3.43s. Assuming a fixed 2.5s made a 90s request come
// out at 80s on a 108bpm track (and ~63s on a fast one) — pass the real barSec once the track is
// known. Min 6 so even a tiny reel has an arc.
export const shotsForSeconds = (sec: number, barSec: number = DEFAULT_BAR_SEC) =>
  Math.max(6, Math.round(Math.max(12, sec) / (barSec > 0 ? barSec : DEFAULT_BAR_SEC)));
