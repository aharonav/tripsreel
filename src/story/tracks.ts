import { readFileSync, existsSync } from "node:fs";

// The music catalog (assets/tracks/catalog.json), populated offline by scripts/add_track.py.
// Each track carries its vibe + the edit-grammar music profile it maps to, its beatmap, and its
// audio file. Vibe selection (UI) and the AI default (by grammar profile) both resolve to a
// track here — shared by plan.ts (initial cut) and select.ts (re-roll) so they pick alike.
export interface TrackEntry {
  id: string; title: string; vibe: string; profile: string;
  file: string; beatmap: string; bpm?: number; durationSec?: number;
  source?: string; license?: string;
  // Destination keywords (lowercase countries/cities/islands) this track belongs to, e.g. samba →
  // ["brazil","rio","bahia"]. The AI pick matches the trip's destination against these so the
  // music matches WHERE the group went. Empty/absent = mood-only track (picked by vibe/profile).
  regions?: string[];
}

const CATALOG_PATH = "assets/tracks/catalog.json"; // cwd = engine dir when plan/select run

export function loadCatalog(): TrackEntry[] {
  try { return existsSync(CATALOG_PATH) ? JSON.parse(readFileSync(CATALOG_PATH, "utf8")) : []; }
  catch { return []; }
}

// Prefer the LONGEST candidate: a track shorter than the reel would cap its length (a 70s song
// can't score a 90s reel), so the longest match is always the safe pick.
const longest = (list: TrackEntry[]): TrackEntry => [...list].sort((a, b) => (b.durationSec ?? 0) - (a.durationSec ?? 0))[0];

// Pick a track. Priority:
//   1. explicit vibe (the user chose one in the editor) — region-matched within that vibe if possible
//   2. AI pick → the trip's DESTINATION ("the music matches where you went": Brazil → samba,
//      India → bollywood, a Greek island → tropical house)
//   3. AI pick with no destination match → the grammar's music profile (mood)
// Returns null when the catalog is empty (caller falls back to the default beatmap).
export function pickTrack(
  catalog: TrackEntry[],
  opts: { trackId?: string; vibe?: string; profile?: string; destination?: string; needSec?: number },
): TrackEntry | null {
  if (!catalog.length) return null;
  // The user picked an exact track in the editor — nothing else gets a say.
  if (opts.trackId) {
    const exact = catalog.find((t) => t.id === opts.trackId);
    if (exact) return exact;
  }
  // A track SHORTER than the reel silently truncates it: the compiler can't lay a shot past the last
  // beat, so the surplus shots — including photos the user pinned — are dropped with no error. Two
  // catalog tracks are only ~66s, so a 90s request could quietly come back as 66s. Filter them out
  // before choosing, keeping a bar of headroom for the closing card.
  if (opts.needSec) {
    const fits = catalog.filter((t) => (t.durationSec ?? 0) >= opts.needSec! + 5);
    if (fits.length) catalog = fits;
    else console.error(`tracks: none reach ${Math.round(opts.needSec)}s — using the longest available`);
  }
  const dest = (opts.destination || "").toLowerCase();
  const inRegion = (t: TrackEntry) => !!t.regions?.length && t.regions.some((r) => dest.includes(r));

  // A region-tagged track is CULTURALLY specific (samba, bollywood, oud). Playing it over a trip it
  // doesn't match is worse than a generic track — so outside its region it's a last resort only.
  const generic = (list: TrackEntry[]) => list.filter((t) => !t.regions?.length);
  const pick = (list: TrackEntry[]) => {
    const g = generic(list);
    return longest(g.length ? g : list);
  };

  if (opts.vibe && opts.vibe !== "ai") {
    const m = catalog.filter((t) => t.vibe === opts.vibe);
    if (m.length) {
      const regional = m.filter(inRegion);              // "feelgood" in Brazil → samba, not generic pop
      return regional.length ? longest(regional) : pick(m);
    }
  }
  if (dest) {
    const m = catalog.filter(inRegion);
    if (m.length) {
      const onProfile = m.filter((t) => t.profile === opts.profile);  // destination AND mood agree
      return longest(onProfile.length ? onProfile : m);
    }
  }
  if (opts.profile) {
    const g = generic(catalog.filter((t) => t.profile === opts.profile));
    if (g.length) return longest(g);
  }
  // The mood has no culture-neutral track (every "feelgood" one is samba/latin/afrobeat). Reach for
  // a neutral track from ANOTHER mood rather than score a Paris trip with samba — upbeat first,
  // since that's the safe default for a trip reel.
  const neutral = generic(catalog);
  if (neutral.length) {
    for (const profile of ["edm", "pop", "lofi", "cinematic"]) {
      const m = neutral.filter((t) => t.profile === profile);
      if (m.length) return longest(m);
    }
    return longest(neutral);
  }
  return catalog[0];
}

// CC-BY etc. require a visible credit; the Pixabay License does not. Returns the small end-card
// credit line for a track, or undefined when none is required.
export function creditFor(t: TrackEntry | null): string | undefined {
  if (!t) return undefined;
  const lic = (t.license || "").toLowerCase();
  if (lic.includes("pixabay") || lic.includes("cc0") || lic.includes("public domain")) return undefined;
  return `Music: ${t.title}`; // CC-BY / library tracks: attribute
}
