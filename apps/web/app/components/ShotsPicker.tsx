"use client";
// THE SHOTS PICKER — full screen, three across, and THE NUMBER IS THE CONTROL.
//
// Director mode. People don't want a story engine deciding where their photos go; they want to
// point at photos in the order they should play and hear the cut land on the beat. The reel opens
// already numbered in time order (the trip, as it happened), so the job is fixing exceptions:
//
//   tap a photo         it leaves the reel (everything after it renumbers); tap again and it is
//                       back where it belongs in time — not at the end
//   tap its NUMBER      "Move to #": the grid stays live — tap the photo whose place it should
//                       take, or pick a number in the bar at the bottom. The photo SLIDES there
//                       (the others shift) and the view follows it. One gesture to put #20 at #3.
//   ★ on a chosen tile  a highlight — it holds longer and hits on the music's accent
//   "All, in time order" / "Clear"   the one-tap defaults, so nobody has to tap 36 times
//
// Before this, a tap meant "add as the NEXT number" — so moving one photo from 20 to 3 meant
// taking seventeen photos out and tapping them back in. The number looked like a label and
// behaved like a queue ("I don't understand the selection of order", 2026-10-31). The first
// "Move to #" was a modal sheet over a frozen grid: the badge changed, the photo didn't move, and
// you couldn't scroll to see where it went ("once the user picks the number the image should be
// repositioned, and the scroll should move even when the bar is open", same day).
//
// The order you build here IS the reel (the engine's director mode keeps it verbatim — nothing
// moves a shot to be the "opener" or the "group ending" any more).
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { GridItem } from "@/lib/types";

const A = "#5CE6C0", A2 = "#9B8CFF", AMBER = "#F5B85C";
/** The Move bar's height — the grid gets that much bottom padding while it is open, so the last
 *  rows can still scroll up from under it. */
const BAR_H = 176;

export function ShotsPicker({
  grid, order, stars, cap, isChat,
  onOrder, onStars, onAddPhotos, adding, onBack, onDone, backLabel, doneLabel,
  loading = false, length, onLength, budget, note,
}: {
  grid: GridItem[];
  /** The reel, in play order — media ids. The badge on a tile is its index here + 1. */
  order: string[];
  /** The starred (highlight) shots. */
  stars: string[];
  cap: number;
  isChat: boolean;
  onOrder: (ids: string[]) => void;
  onStars: (ids: string[]) => void;
  onAddPhotos: (files: File[]) => void;
  /** The reel's length — it IS the shot count, so the canvas's three presets live here, with the
   *  shots they buy. */
  length?: number;
  onLength?: (n: number) => void;
  /** The live budget line + whatever the editor needs to say about it. */
  budget?: React.ReactNode;
  /** Staging notes: photos added, a re-roll pending. */
  note?: React.ReactNode;
  /** The grid is still being built (a few seconds of unzipping). Show the picker with its shots
   *  arriving rather than a loading page in front of it — the wait is part of this screen. */
  loading?: boolean;
  adding: boolean;
  onBack: () => void;
  onDone: () => void;
  backLabel: string;
  doneLabel: string;
}) {
  const pos = useMemo(() => new Map(order.map((id, i) => [id, i + 1])), [order]);
  const sel = useMemo(() => new Set(order), [order]);
  const starSet = useMemo(() => new Set(stars), [stars]);
  // Where each photo falls in TIME (EXIF, else file name) — the grid arrives in play order on a
  // director reel, so time has to be computed, not read off the index.
  const timeRank = useMemo(() => {
    const sorted = [...grid].sort((a, b) => (a.timestamp || "").localeCompare(b.timestamp || "") || (a.file || "").localeCompare(b.file || ""));
    return new Map(sorted.map((g, i) => [g.mediaId, i]));
  }, [grid]);
  /** A photo coming back in goes where it WAS (right after the photo that preceded it, remembered
   *  when it was taken out) — "I removed it by mistake" is the common case. Otherwise, its place in
   *  time: after as many chosen photos as were taken before it. */
  const before = useRef(new Map<string, string | null>());
  const putBack = (ids: string[], id: string) => {
    const prev = before.current.get(id);
    let at: number;
    if (prev === null) at = 0;
    else if (prev && ids.includes(prev)) at = ids.indexOf(prev) + 1;
    else { const r = timeRank.get(id) ?? Infinity; at = ids.filter((x) => (timeRank.get(x) ?? Infinity) <= r).length; }
    return [...ids.slice(0, at), id, ...ids.slice(at)];
  };

  // THE TILES HOLD STILL WHEN YOU TAP THEM — AND SLIDE WHEN YOU MOVE THEM.
  //
  // Chosen shots lead and the rest follow, but that layout is decided ONCE, when the picker opens
  // (and again only if the photos themselves change). Recomputing it on every tap meant each tap
  // reshuffled the whole grid: the tile under your finger became a different photo, and the scroll
  // position jumped (measured: scrollTop 600 → 257 on a single tap). Picking is a browsing task,
  // and the list you are browsing has to hold still — a photo taken out dims in place, and tapped
  // back in it is numbered in place.
  //
  // A MOVE is different: you asked for the photo to be somewhere else, so it goes there — the
  // tile is lifted out of the layout and dropped in front of the photo that now follows it, the
  // tiles in between shift by one (FLIP-animated so the eye can follow), and the view scrolls to
  // it. The same happens on a tap-in only when the tile would otherwise sit between the wrong
  // neighbours (after a reload the un-chosen are at the tail; numbered #7 there, it belongs up
  // between #6 and #8).
  const gridKey = useMemo(() => grid.map((g) => g.mediaId).join(","), [grid]);
  const freshLayout = () => {
    const byId = new Map(grid.map((g) => [g.mediaId, g]));
    const chosen = order.filter((id) => byId.has(id));
    return [...chosen, ...grid.filter((g) => !sel.has(g.mediaId)).map((g) => g.mediaId)];
  };
  const [layout, setLayout] = useState<string[]>(freshLayout);
  const laidOutFor = useRef(gridKey);
  useEffect(() => {
    if (laidOutFor.current === gridKey) return;
    laidOutFor.current = gridKey;
    setLayout(freshLayout());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gridKey]);
  const cells = useMemo(() => {
    const byId = new Map(grid.map((g) => [g.mediaId, g]));
    const out = layout.map((id) => byId.get(id)).filter((g): g is GridItem => !!g);
    const placed = new Set(layout);
    return [...out, ...grid.filter((g) => !placed.has(g.mediaId))];
  }, [grid, layout]);

  /** Where `id` has to sit in the layout so that, reading the chosen tiles top to bottom, the
   *  numbers climb: right before the photo that follows it in `ids` (or right after the one that
   *  precedes it, when it is last). null when it already sits between those neighbours. */
  const settle = (lay: string[], ids: string[], id: string): string[] | null => {
    const at = ids.indexOf(id), li = lay.indexOf(id);
    if (at < 0 || li < 0) return null;
    const chosen = new Set(ids);
    const prevInLay = [...lay.slice(0, li)].reverse().find((x) => chosen.has(x)) ?? null;
    const nextInLay = lay.slice(li + 1).find((x) => chosen.has(x)) ?? null;
    const wantPrev = at > 0 ? ids[at - 1] : null;
    const wantNext = at < ids.length - 1 ? ids[at + 1] : null;
    if (prevInLay === wantPrev && nextInLay === wantNext) return null;
    const rest = lay.filter((x) => x !== id);
    const to = wantNext ? rest.indexOf(wantNext) : wantPrev ? rest.indexOf(wantPrev) + 1 : 0;
    if (to < 0) return null;
    return [...rest.slice(0, to), id, ...rest.slice(to)];
  };

  // FLIP: snapshot every tile's rect BEFORE the layout changes (right here, synchronously — rects
  // are viewport-relative, so a snapshot taken earlier would be wrong after any scroll), then in
  // the layout effect translate each moved tile back to where it was and let it transition home.
  const tileEls = useRef(new Map<string, HTMLDivElement>());
  const flipFrom = useRef<Map<string, DOMRect> | null>(null);
  const followId = useRef<string | null>(null);
  const relayout = (next: string[], follow: string | null) => {
    const snap = new Map<string, DOMRect>();
    for (const [id, el] of tileEls.current) snap.set(id, el.getBoundingClientRect());
    flipFrom.current = snap;
    followId.current = follow;
    setLayout(next);
  };
  useLayoutEffect(() => {
    const from = flipFrom.current; flipFrom.current = null;
    const follow = followId.current; followId.current = null;
    // Follow the moved tile — BEFORE the transforms below, which would put its box back at the old
    // spot for the scroll to aim at (smooth scrolling starts next frame, so the rects measured
    // below are still pre-scroll).
    if (follow) tileEls.current.get(follow)?.scrollIntoView({ block: "center", behavior: "smooth" });
    if (from) {
      for (const [id, el] of tileEls.current) {
        const p = from.get(id); if (!p) continue;
        const r = el.getBoundingClientRect();
        const dx = p.left - r.left, dy = p.top - r.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
        const mover = id === follow;
        el.style.transition = "none";
        el.style.transform = `translate(${dx}px,${dy}px)`;
        if (mover) el.style.zIndex = "4";
        void el.offsetWidth;   // flush, so the transition below starts from the translated spot
        el.style.transition = `transform ${mover ? ".42s" : ".28s"} cubic-bezier(.2,.8,.2,1)`;
        el.style.transform = "";
        window.setTimeout(() => { el.style.transition = ".16s"; el.style.zIndex = ""; }, 460);
      }
    }
  }, [layout]);

  // The photo whose number was tapped — the Move bar is open for it and the grid is its target.
  const [moving, setMoving] = useState<string | null>(null);
  useEffect(() => { if (moving && !sel.has(moving)) setMoving(null); }, [moving, sel]);
  const moveTo = (id: string, n: number) => {
    const rest = order.filter((x) => x !== id);
    const at = Math.max(0, Math.min(rest.length, n - 1));
    const ids = [...rest.slice(0, at), id, ...rest.slice(at)];
    onOrder(ids);
    const lay = settle(layout, ids, id);
    if (lay) relayout(lay, id);
    setMoving(null);
  };

  const n = order.length;
  const atCap = n >= cap;
  const pickable = grid.filter((g) => !g.staged);
  const allIn = pickable.length > 0 && pickable.every((g) => sel.has(g.mediaId));

  const tap = (g: GridItem) => {
    if (moving) {
      // The grid is the destination while the bar is open: a numbered photo = "take its place";
      // the moving photo itself = never mind; an un-chosen photo = nothing.
      if (g.mediaId === moving) setMoving(null);
      else if (sel.has(g.mediaId)) moveTo(moving, pos.get(g.mediaId) ?? n);
      return;
    }
    if (sel.has(g.mediaId)) {
      const i = order.indexOf(g.mediaId);
      before.current.set(g.mediaId, i > 0 ? order[i - 1] : null);
      onOrder(order.filter((id) => id !== g.mediaId));
      if (starSet.has(g.mediaId)) onStars(stars.filter((id) => id !== g.mediaId));
    } else {
      const ids = putBack(order, g.mediaId);
      onOrder(ids);
      const lay = settle(layout, ids, g.mediaId);
      if (lay) relayout(lay, null);
    }
  };
  const star = (g: GridItem) => {
    if (!sel.has(g.mediaId)) return;
    onStars(starSet.has(g.mediaId) ? stars.filter((id) => id !== g.mediaId) : [...stars, g.mediaId]);
  };
  // The grid is the trip in time order, so "all" = that order — the sensible reel when you don't
  // want to pick. Keeps whatever you already numbered first.
  const allInTimeOrder = () => {
    const rest = pickable.filter((g) => !sel.has(g.mediaId)).map((g) => g.mediaId);
    onOrder([...order, ...rest]);
  };
  const clear = () => { onOrder([]); onStars([]); setMoving(null); };

  const headBtn: React.CSSProperties = { fontSize: 11, fontWeight: 600, color: A, cursor: "pointer", padding: "5px 9px", borderRadius: 8, background: "rgba(92,230,192,.1)", border: "1px solid rgba(92,230,192,.25)", whiteSpace: "nowrap", userSelect: "none", WebkitTapHighlightColor: "transparent" };
  const movingNo = moving ? pos.get(moving) : undefined;

  return (
    <div data-testid="shots-picker" data-moving={moving ? "1" : "0"} style={{ position: "absolute", inset: 0, zIndex: 8, background: "#0a0c0f", display: "flex", flexDirection: "column", animation: "tr-up .22s ease" }}>

      <div style={{ flex: "none", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 18px 10px" }}>
        <span onClick={onBack} style={{ fontSize: 13, color: "rgba(255,255,255,.6)", cursor: "pointer" }}>{backLabel}</span>
        <span style={{ fontSize: 14.5, fontWeight: 700, color: "#fff" }}>Your shots</span>
        <span style={{ width: 44 }} />
      </div>

      <div style={{ flex: "none", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "0 18px 10px" }}>
        <span data-testid="shots-lead" style={{ fontSize: 11.5, color: moving ? A2 : "rgba(255,255,255,.55)", lineHeight: 1.35, fontWeight: moving ? 600 : 400 }}>
          {loading ? "Opening your trip…"
            : moving ? `Moving #${movingNo} — tap the photo whose place it takes, or pick a number below`
            : !n ? "Tap photos to put them in — they're numbered in time order; tap a number to move one"
            : "The numbers are the play order — tap a number to move that photo"}
        </span>
        <div style={{ display: "flex", alignItems: "center", gap: 7, flex: "none" }}>
          {!loading && !moving && pickable.length > 0 && (
            allIn
              ? <span data-testid="shots-clear" onClick={clear} style={{ ...headBtn, color: "rgba(255,255,255,.7)", background: "rgba(255,255,255,.06)", border: "1px solid rgba(255,255,255,.14)" }}>Clear</span>
              : <span data-testid="shots-all" onClick={allInTimeOrder} style={headBtn}>{n ? "Add the rest" : "All, in time order"}</span>
          )}
          <span data-testid="shots-count" style={{ fontFamily: "var(--mono)", fontSize: 11, color: atCap ? "#fff" : A, whiteSpace: "nowrap" }}>
            {loading ? `… / ${cap}` : `${n} / ${cap}`}
          </span>
        </div>
      </div>

      {onLength && (
        <div style={{ flex: "none", display: "flex", gap: 7, padding: "0 18px 10px" }}>
          {[{ v: 30, c: 12 }, { v: 60, c: 24 }, { v: 90, c: 36 }].map((o) => {
            const on = length === o.v;
            return (
              <div key={o.v} data-testid={`len-shots-${o.v}`} onClick={() => onLength(o.v)}
                style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 1, textAlign: "center", borderRadius: 11, padding: "9px 4px", cursor: "pointer", transition: ".16s",
                  ...(on ? { background: "rgba(92,230,192,.12)", border: `1px solid rgba(92,230,192,.45)`, color: A }
                    : { background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.08)", color: "rgba(255,255,255,.65)" }) }}>
                <span style={{ fontSize: 13.5, fontWeight: 700 }}>{o.v}s</span>
                <span style={{ fontSize: 9.5, opacity: 0.7 }}>{o.c} shots</span>
              </div>
            );
          })}
        </div>
      )}
      {budget && <div style={{ flex: "none", padding: "0 18px 9px" }}>{budget}</div>}

      {/* The 4px of headroom is not decoration: a tile's selection ring is a BOX-SHADOW, drawn
          outside the tile, and with zero top padding the scroll container clipped it. The bottom
          padding grows while the Move bar is open, so the grid still scrolls out from under it. */}
      <div className="trs-scroll" data-testid="shots-scroll" style={{ flex: 1, overflowY: "auto", padding: `4px 14px ${moving ? BAR_H : 14}px` }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 5 }}>
          <label style={{ aspectRatio: "3 / 4", borderRadius: 10, border: "1.5px dashed rgba(92,230,192,.45)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 4, cursor: "pointer", opacity: moving ? 0.35 : 1 }}>
            {adding
              ? <span style={{ width: 17, height: 17, border: "2px solid rgba(255,255,255,.2)", borderTopColor: A, borderRadius: "50%", animation: "tr-spin .8s linear infinite" }} />
              : <span style={{ fontSize: 19, color: A, lineHeight: 1 }}>+</span>}
            <span style={{ fontSize: 9.5, color: A, fontWeight: 600 }}>{adding ? "Uploading…" : "Add photos"}</span>
            <input type="file" accept="image/*" multiple hidden disabled={adding || !!moving}
              onChange={(e) => { onAddPhotos(Array.from(e.target.files || [])); e.currentTarget.value = ""; }} />
          </label>

          {loading && Array.from({ length: 11 }).map((_, i) => (
            <div key={`sk${i}`} data-testid="shot-skeleton" style={{
              aspectRatio: "3 / 4", borderRadius: 10, background: "linear-gradient(100deg,#14161a 30%,#1c2027 50%,#14161a 70%)",
              backgroundSize: "200% 100%", animation: "tr-shimmer 1.4s linear infinite",
            }} />
          ))}

          {cells.map((g) => {
            const on = sel.has(g.mediaId);
            const starred = starSet.has(g.mediaId);
            const isMover = moving === g.mediaId;
            // While a move is open: numbered tiles are drop targets, the rest step back.
            const target = !!moving && on && !isMover;
            return (
              <div key={g.mediaId} data-testid="shot-tile" data-media={g.mediaId} data-time={g.timestamp ?? ""}
                data-selected={on ? "1" : "0"} data-staged={g.staged ? "1" : "0"} data-starred={starred ? "1" : "0"}
                data-moving={isMover ? "1" : "0"}
                ref={(el) => { if (el) tileEls.current.set(g.mediaId, el); else tileEls.current.delete(g.mediaId); }}
                onClick={() => tap(g)}
                style={{
                  position: "relative", aspectRatio: "3 / 4", borderRadius: 10, cursor: "pointer",
                  transition: ".16s", overflow: "hidden", background: "#14161a", WebkitTapHighlightColor: "transparent",
                  ...(isMover ? { boxShadow: `0 0 0 3px ${A2}, 0 6px 24px rgba(155,140,255,.45)` }
                    : starred ? { boxShadow: `0 0 0 2px ${AMBER}` } : on ? { boxShadow: `0 0 0 2px ${A}` } : {}),
                  ...(moving && !on && !isMover ? { opacity: 0.35 } : {}),
                }}>
                {g.thumb_url && <img src={g.thumb_url} alt="" loading="lazy" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />}

                {/* Dim: an unchosen shot. */}
                {!on && <div style={{ position: "absolute", inset: 0, background: `rgba(5,6,8,${atCap ? ".66" : ".42"})` }} />}

                {/* THE NUMBER IS A BUTTON: tap it to move the photo to another position. Bigger than the
                    text it carries so a thumb finds it without hitting the tile. While a move is open
                    it is a drop target like the tile under it. */}
                {on ? (
                  <button data-testid="shot-number" aria-label={isMover ? "Cancel move" : target ? `Put it at #${pos.get(g.mediaId) ?? ""}` : `Move photo #${pos.get(g.mediaId) ?? ""}`}
                    onClick={(e) => { e.stopPropagation(); if (moving) tap(g); else setMoving(g.mediaId); }}
                    style={{
                      position: "absolute", top: 5, right: 5, minWidth: 28, height: 28, padding: "0 7px", borderRadius: 99, border: "none",
                      display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 800, cursor: "pointer",
                      fontFamily: "var(--mono)", background: isMover ? A2 : starred ? AMBER : A, color: isMover ? "#fff" : "#04221d", lineHeight: 1,
                      boxShadow: "0 2px 8px rgba(0,0,0,.45)", WebkitTapHighlightColor: "transparent",
                      ...(target ? { background: "#fff", color: "#111", boxShadow: `0 0 0 2px ${A2}, 0 2px 8px rgba(0,0,0,.45)` } : {}),
                    }}>{pos.get(g.mediaId) ?? "•"}</button>
                ) : (
                  <div style={{
                    position: "absolute", top: 6, right: 6, minWidth: 24, height: 24, padding: "0 5px", borderRadius: 99,
                    display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11.5, fontWeight: 700,
                    fontFamily: "var(--mono)", pointerEvents: "none",
                    background: "rgba(0,0,0,.45)", border: "1.5px solid rgba(255,255,255,.55)", color: "#fff",
                  }}>+</div>
                )}

                {g.caption && <span title={g.caption} style={{ position: "absolute", top: 6, left: 6, fontSize: 11, pointerEvents: "none" }}>💬</span>}
                {g.mine && <span style={{ position: "absolute", top: 34, left: 9, width: 6, height: 6, borderRadius: "50%", background: A2, pointerEvents: "none" }} />}

                {/* The one control on a tile: ★ — hold longer, hit on the beat. Hidden while a move
                    is open, so the whole tile is the drop target. */}
                {on && !moving && (
                  <button data-testid="shot-star" aria-label={starred ? "Remove highlight" : "Make this a highlight"}
                    aria-pressed={starred}
                    onClick={(e) => { e.stopPropagation(); star(g); }}
                    style={{ position: "absolute", bottom: 6, right: 6, width: 26, height: 26, borderRadius: 8, display: "flex",
                      alignItems: "center", justifyContent: "center", fontSize: 13, cursor: "pointer", padding: 0, lineHeight: 1,
                      backdropFilter: "blur(6px)", WebkitTapHighlightColor: "transparent",
                      ...(starred ? { background: AMBER, color: "#2b1a00", border: "none" }
                        : { background: "rgba(0,0,0,.55)", color: "rgba(255,255,255,.85)", border: "1px solid rgba(255,255,255,.25)" }) }}>★</button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {moving && sel.has(moving) && (
        <MoveBar
          n={n} from={pos.get(moving) ?? 1}
          thumb={grid.find((g) => g.mediaId === moving)?.thumb_url ?? null}
          onPick={(k) => moveTo(moving, k)}
          onClose={() => setMoving(null)}
        />
      )}

      <div style={{ flex: "none", padding: "10px 18px calc(14px + env(safe-area-inset-bottom))", borderTop: "1px solid rgba(255,255,255,.06)" }}>
        {note}
        <span data-testid="shots-hint" style={{ fontSize: 11, color: "rgba(255,255,255,.5)" }}>
          {stars.length
            ? `${stars.length} highlight${stars.length > 1 ? "s" : ""} — each lands on a beat of the song`
            : "Tap a photo to take it out or put it back · tap its number to move it · ★ highlight"}
        </span>
        {/* NEXT, where the thumb is: full width at the bottom. Same button in the editor, labelled Done. */}
        <div onClick={loading ? undefined : onDone} data-testid="shots-done" role="button"
          style={{ marginTop: 10, display: "flex", alignItems: "center", justifyContent: "center", gap: 8, fontWeight: 700, fontSize: 15, padding: 14, borderRadius: 14, color: "#04221d", background: `linear-gradient(135deg,${A},#56D6F5)`, boxShadow: "0 8px 26px rgba(92,230,192,.25)", cursor: loading ? "default" : "pointer", opacity: loading ? 0.45 : 1, userSelect: "none", WebkitTapHighlightColor: "transparent" }}>
          {doneLabel}
        </div>
      </div>
    </div>
  );
}

/** The Move bar: sits over the footer, NOT over the grid — no backdrop, so the grid above it still
 *  scrolls and every numbered photo is a drop target. In the bar itself: every position as a
 *  thumb-sized chip in a strip that opens on the current one, and First / Last, the two moves
 *  people make most. ✕ changes nothing. */
function MoveBar({ n, from, thumb, onPick, onClose }: {
  n: number; from: number; thumb: string | null;
  onPick: (k: number) => void; onClose: () => void;
}) {
  const cur = useRef<HTMLButtonElement>(null);
  useEffect(() => { cur.current?.scrollIntoView({ inline: "center", block: "nearest" }); }, []);
  const chip = (k: number): React.CSSProperties => ({
    flex: "none", width: 42, height: 42, borderRadius: 12, border: "none", cursor: "pointer", fontFamily: "var(--mono)",
    fontSize: 14, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", WebkitTapHighlightColor: "transparent",
    ...(k === from ? { background: A2, color: "#fff", boxShadow: "0 0 0 2px rgba(155,140,255,.35)" }
      : { background: "rgba(255,255,255,.07)", color: "#fff", border: "1px solid rgba(255,255,255,.12)" }),
  });
  const quick: React.CSSProperties = { flex: 1, padding: "10px 8px", borderRadius: 12, border: "1px solid rgba(255,255,255,.14)", background: "rgba(255,255,255,.06)", color: "#fff", fontSize: 12.5, fontWeight: 700, cursor: "pointer", WebkitTapHighlightColor: "transparent" };
  return (
    <div data-testid="move-sheet" style={{ position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 30, height: BAR_H, boxSizing: "border-box", background: "#111418", borderTop: `1px solid rgba(155,140,255,.35)`, borderRadius: "18px 18px 0 0", padding: "12px 16px calc(12px + env(safe-area-inset-bottom))", boxShadow: "0 -12px 40px rgba(0,0,0,.6)", animation: "tr-up .2s ease" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
        {thumb && <img src={thumb} alt="" style={{ width: 32, height: 42, borderRadius: 7, objectFit: "cover", flex: "none", boxShadow: `0 0 0 2px ${A2}` }} />}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: "#fff" }}>Move photo #{from} to…</div>
          <div style={{ fontSize: 11, color: "rgba(255,255,255,.5)", marginTop: 2 }}>Tap a photo above to take its place — the rest shift by one.</div>
        </div>
        <button aria-label="Cancel" data-testid="move-cancel" onClick={onClose} style={{ width: 30, height: 30, borderRadius: 99, border: "none", background: "rgba(255,255,255,.08)", color: "#fff", cursor: "pointer", fontSize: 14, flex: "none" }}>✕</button>
      </div>
      <div className="trs-scroll" style={{ display: "flex", gap: 7, overflowX: "auto", padding: "3px 2px 5px", scrollSnapType: "x proximity" }}>
        {Array.from({ length: n }, (_, i) => i + 1).map((k) => (
          <button key={k} ref={k === from ? cur : undefined} data-testid="move-to" data-n={k} aria-label={`Position ${k}`}
            onClick={() => onPick(k)} style={{ ...chip(k), scrollSnapAlign: "center" }}>{k}</button>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        <button data-testid="move-first" onClick={() => onPick(1)} style={quick}>⇤ Make it first</button>
        <button data-testid="move-last" onClick={() => onPick(n)} style={quick}>Make it last ⇥</button>
      </div>
    </div>
  );
}
