import { Curation, CuratedMoment } from "./provider";
import { hammingLE, usablePhash, PHASH_DUP_MAX } from "./trim";
import { Timeline, DropReason } from "../ingest/timeline";
import { Role, Energy } from "../editplan/types";

// Advanced selection (Pro, design §3): the user tweaks the AI cut — exclude/pin shots,
// reorder, edit captions — and the engine RE-FLOWS the EditPlan around the picks, preserving
// the arc (hook → journey → drop → send-off), beat-sync and the drop. This is a deterministic
// transform on the Curation, so the UI re-flows instantly with no extra LLM call.

export interface SelectionEdits {
  exclude?: string[];                          // media the user removed from the cut
  pin?: string[];                              // media force-included (must-include)
  order?: string[];                            // desired order of journey media (subset ok)
  captions?: Record<string, string | null>;   // override caption text (null = remove caption)
  feature?: string;                            // the shot the user chose to BE the drop (hero moment)
  // "This photo plays after that one", keyed by FILE NAME on both sides. Ordering is expressed as a
  // timestamp, never as an `order` list — trim.ts re-sorts chronologically and would undo a list.
  placements?: Record<string, string>;
  // TAP-TO-FOCUS: mediaId → the point the user tapped (0..1 fractions of the SOURCE photo), for a
  // subject the AI's own face-based framing can't find — no face to detect on a kitesurfer who's a
  // dot on the water. Just the point: the zoom LEVEL is one fixed constant (see applyZoomFocus),
  // and the photo's real pixel size is looked up from the timeline, not sent over the wire.
  // snake_case, unlike this interface's other fields — DELIBERATELY: like exclude/pin/order/
  // captions/feature/placements above, this is read directly off the JSON the Python API writes
  // to edits.json, with no translation layer. A first version spelled it `zoomFocus` the way a
  // normal TS field would be, and `edits.zoomFocus` was silently `undefined` forever — the point
  // reached the database and the grid showed it as set, but select.ts's guard never once ran.
  zoom_focus?: Record<string, { x: number; y: number }>;
  // DIRECTOR MODE: "director" = the user ordered the shots; `order` is the whole reel, in play
  // order, and nothing may reorder it (see story/director.ts). Absent/"story" = the AI's cut.
  mode?: "director" | "story";
  // The starred shots, in play order. The first is the drop; each lands on a musical accent.
  // Supersedes `feature` (kept for older clients: a lone feature is a one-star list).
  highlights?: string[];
  // Where the song starts (seconds into the track), chosen by the user for their own song.
  music_start_sec?: number | null;
}

// The single, fixed "zoom in" level a tapped focus point renders at — deliberately not a per-shot
// dial (design decision: one clear action, not another slider). Verified on a real photo at this
// exact value: a kitesurfer at 8% of the frame came out sharp and centered; see kenburns.test.ts.
export const ZOOM_FOCUS_LEVEL = 2.0;

// Apply AFTER the final shot list is set (moments have been trimmed/reordered/re-picked), the same
// rule captions/reattachCaptions follows — a rendering decision baked in earlier gets silently
// dropped by whatever pass runs after it. `zoomFocus` bakes the photo's real pixel size onto the
// moment from the timeline, so the renderer never needs a second lookup (and can never mix up "a
// fraction of the photo" with "a fraction of the 9:16 frame" — the bug the first version of the
// underlying math had).
type ZoomFocus = import("../editplan/types").Moment["zoomFocus"];
export function applyZoomFocus<M extends { mediaId: string }>(
  moments: M[],
  zoom_focus: Record<string, { x: number; y: number }> | undefined,
  // Duck-typed on purpose: some callers (select.ts) only ever parse a LOOSE subset of timeline.json
  // (id/file/timestamp/phash, no width/height declared) — widening that local type is more coupling
  // than this needs. All that's actually required is width/height per media id.
  timeline: { media: { id: string; width?: number; height?: number }[] },
): (M & { zoomFocus?: ZoomFocus })[] {
  if (!zoom_focus || !Object.keys(zoom_focus).length) return moments;
  const dims = new Map(timeline.media.map((m) => [m.id, { w: m.width, h: m.height }]));
  return moments.map((m) => {
    const f = zoom_focus[m.mediaId];
    const d = f && dims.get(m.mediaId);
    if (!f || !d?.w || !d?.h) return m;
    return { ...m, zoomFocus: { x: f.x, y: f.y, imgW: d.w, imgH: d.h, zoom: ZOOM_FOCUS_LEVEL } };
  });
}

// Apply edits to a curation → a new curation (pure). hook stays first; the drop (peak) and
// send-off stay in their structural slots; only journey shots reorder.
export function applyEdits(curation: Curation, edits: SelectionEdits): Curation {
  const exclude = new Set(edits.exclude ?? []);
  let moments: CuratedMoment[] = curation.moments
    .filter((m) => !exclude.has(m.mediaId))
    .map((m) => ({ ...m }));

  // Pin: ensure present + flagged must-include (don't re-add an excluded id).
  for (const id of edits.pin ?? []) {
    if (exclude.has(id)) continue;
    const existing = moments.find((m) => m.mediaId === id);
    if (existing) { existing.mustInclude = true; existing.userPick = true; }
    else moments.push({ mediaId: id, role: "journey", energy: "warm", mustInclude: true, userPick: true });
  }

  // Caption overrides (text, or null to clear).
  if (edits.captions) {
    moments = moments.map((m) => {
      if (!(m.mediaId in edits.captions!)) return m;
      const text = edits.captions![m.mediaId];
      if (text == null) { const { caption, ...rest } = m; return rest; }
      return { ...m, caption: { ...(m.caption ?? { media: m.mediaId, text }), media: m.mediaId, text } };
    });
  }

  // Feature: the user explicitly chose THIS shot as the moment. Make it the drop (so the music's
  // drop, the boom, and the hold all land on it) and demote whatever the engine had picked. Honored
  // over the automatic drop selection — it's a hard user choice.
  if (edits.feature && !exclude.has(edits.feature)) {
    const fid = edits.feature;
    let target = moments.find((m) => m.mediaId === fid);
    if (!target) { target = { mediaId: fid, role: "journey", energy: "high", mustInclude: true }; moments.push(target); }
    for (const m of moments) {
      if (m.isDrop && m.mediaId !== fid) { m.isDrop = false; m.natSound = undefined; if (m.role === "peak") m.role = "journey"; }
    }
    target.isDrop = true; target.role = "peak"; target.energy = "high"; target.mustInclude = true;
  }

  // If the user excluded the climax (and didn't feature a replacement), re-pick one so the film
  // still lands a drop (boom).
  if (curation.moments.some((m) => m.isDrop) && !moments.some((m) => m.isDrop)) {
    rePickDrop(moments, curation.heroCandidates, exclude);
  }

  if (edits.order?.length) moments = reorderJourney(moments, edits.order);
  return { ...curation, moments };
}

// Promote the best remaining moment to the drop. Prefer the plan's ranked heroCandidates (the
// celebration replies and the AI's visual pick, best first) — those carry the signals that chose
// the climax in the first place. Only if none survive do we fall back to the positional heuristic:
// highest energy, latest position. Skips the hook/send-off bookends.
const ENERGY_RANK: Record<Energy, number> = { rapid: 3, high: 3, warm: 2, calm: 1 };
function rePickDrop(moments: CuratedMoment[], candidates?: string[], exclude?: Set<string>): void {
  for (const id of candidates ?? []) {
    if (exclude?.has(id)) continue;                       // the user removed this one too
    const i = moments.findIndex((m) => m.mediaId === id && m.role !== "hook" && m.role !== "send_off");
    if (i >= 0) { moments[i] = { ...moments[i], isDrop: true, role: "peak", energy: "high" }; return; }
  }
  let best = -1;
  let bestScore = -Infinity;
  moments.forEach((m, i) => {
    if (m.role === "hook" || m.role === "send_off") return;
    // rank by energy, then by lateness (later index wins ties)
    const score = ENERGY_RANK[m.energy] * 1000 + i;
    if (score > bestScore) { bestScore = score; best = i; }
  });
  if (best >= 0) moments[best] = { ...moments[best], isDrop: true, role: "peak", energy: "high" };
}

// Reorder journey shots by `order`; keep the hook first and the peak/send-off in place.
function reorderJourney(moments: CuratedMoment[], order: string[]): CuratedMoment[] {
  const isStructural = (r: Role) => r === "hook" || r === "peak" || r === "send_off";
  const head = moments.filter((m) => m.role === "hook");
  const tail = moments.filter((m) => m.role === "peak" || m.role === "send_off");
  const middle = moments.filter((m) => !isStructural(m.role));
  const rank = new Map(order.map((id, i) => [id, i]));
  const ranked = [...middle].sort((a, b) => {
    const ra = rank.has(a.mediaId) ? rank.get(a.mediaId)! : Infinity;
    const rb = rank.has(b.mediaId) ? rank.get(b.mediaId)! : Infinity;
    return ra - rb; // listed ids first (in order); the rest keep stable order
  });
  return [...head, ...ranked, ...tail];
}

// ── Grid view model (what the Advanced UI renders) ───────────────────────────────

export interface GridItem {
  mediaId: string;
  file?: string;
  timestamp?: string;
  included: boolean;          // currently in the cut
  mustInclude: boolean;
  greyed: boolean;            // quality-gated out (blurry/dup/screenshot)
  dropReason?: DropReason;
  role?: Role;
  isDrop?: boolean;           // currently the drop / hero moment
  highlight?: boolean;        // director mode: a starred shot
  caption?: string;
}

// Every media item (incl. quality-dropped, greyed) with the AI's include/exclude +
// must-includes pre-marked — the grid the user toggles.
export function buildSelectionGrid(timeline: Timeline, curation: Curation, playOrder?: string[]): GridItem[] {
  const inCut = new Map(curation.moments.map((m) => [m.mediaId, m]));
  // `playOrder` = the FINAL plan's moment order (post music-fit, which reorders — buildup before
  // the drop, hook first…). Included tiles are shown in that order so the strip reads exactly
  // like the reel plays; everything not in the cut follows, chronologically. Without this, a 90s
  // reel's 30+ tiles visibly disagree with the preview.
  // Kept for the `included` truth below; the STRIP itself is ordered chronologically (see the
  // sort at the end) — the user reads it as their trip in time, not as the reel's edit order.
  const orderOf = new Map((playOrder ?? []).map((id, i) => [id, i]));
  // ONE TILE PER SCENE. The same photo shared twice in the chat (hours apart, so the 150s burst
  // dedup never compared them), or a camera-roll photo the user added that also came through the
  // chat, appeared as two identical tiles — and "select all" then put the same shot in the reel
  // twice. Collapse them here, in TWO PASSES: group by perceptual hash, elect one survivor per
  // group, then mark the rest. A single pass can't work — the array order is not the cut order
  // (a chat copy at index 223 preceded the added copy at 257), so the first tile was already
  // emitted as "keep" before we learned a later one was the one actually in the film.
  // A photo the USER added themselves is ALWAYS visible. Three separate bugs shipped as "I can't
  // see my photo" — staged uploads missing from the strip, a cake hidden by a degenerate hash, and
  // a duplicate-hidden shot that re-picking silently skipped. They shared one root cause: the strip
  // hiding something the user had explicitly asked for. Their uploads are now exempt, full stop.
  const mine = (id: string) => timeline.media.find((m) => m.id === id)?.source === "upload";
  const dupOut = new Set<string>();
  {
    const groups: { phash: string; ids: string[] }[] = [];
    for (const m of timeline.media) {
      if (!usablePhash(m.phash)) continue;   // uninformative hash → this tile stands alone
      const g = groups.find((x) => hammingLE(x.phash, m.phash!, PHASH_DUP_MAX));
      if (g) g.ids.push(m.id); else groups.push({ phash: m.phash, ids: [m.id] });
    }
    for (const g of groups) {
      if (g.ids.length < 2) continue;
      // Survivor: the copy in the cut (so the strip agrees with the film), else the first tile.
      // The user's own upload always wins its group (and is never marked out below, even if some
      // other copy won) — the chat's recompressed twin is the one that yields.
      const winner = g.ids.find((id) => mine(id)) ?? g.ids.find((id) => inCut.has(id)) ?? g.ids[0];
      for (const id of g.ids) if (id !== winner && !mine(id)) dupOut.add(id);
    }
  }
  const items = timeline.media.map((m) => {
    const cm = inCut.get(m.id);
    const dup = dupOut.has(m.id);
    return {
      mediaId: m.id,
      file: m.file,
      timestamp: m.timestamp,
      // When the final plan is known it IS the truth: a tile is "in the reel" iff it's in the
      // film. The curation fallback OVER-marked on the plan path (first gen / add-photos): the
      // full curation of a big trip holds ~60 moments while the 90s film plays 36 — the editor
      // then showed 63 tiles selected and told the user to "remove 27".
      included: (orderOf.size ? orderOf.has(m.id) : (!!cm && m.included)) && !dup,
      mustInclude: !!cm?.mustInclude,
      // …and never greyed out either, whatever the quality gate or the dedup decided.
      greyed: (!m.included || dup) && m.source !== "upload",
      dropReason: dup ? ("duplicate" as DropReason) : m.dropReason,
      role: cm?.role,
      isDrop: !!cm?.isDrop,
      highlight: !!(cm?.isHighlight || cm?.isDrop),
      caption: cm?.caption?.text,
    };
  });
  // CHRONOLOGICAL, always. Grouping the selected tiles first meant a 30s reel showed its 12 picks
  // in a block at the head of the strip and the rest of the trip after — you couldn't see where a
  // shot sat in the day. Time order (numeric-id tiebreak for WhatsApp batch shares, which all
  // carry one message timestamp) keeps the strip readable as the trip itself; selection is shown
  // by the highlight ring, not by position.
  const t = (g: GridItem) => Date.parse(g.timestamp || "") || 0;
  const name = (g: GridItem) => g.file ?? "";
  return items
    .map((g, i) => ({ g, i }))
    .sort((a, b) => (t(a.g) - t(b.g)) || name(a.g).localeCompare(name(b.g)) || (a.i - b.i))
    .map((x) => x.g);
}
