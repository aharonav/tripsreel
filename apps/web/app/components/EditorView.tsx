"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useReelSound } from "@/lib/useReelSound";
import { api, API_BASE } from "@/lib/api";
import type { FilmData, GridItem, Job, Track } from "@/lib/types";
import { ShotsPicker } from "./ShotsPicker";
import { ZoomFocusEditor } from "./ZoomFocusEditor";

// The compiled cut, played in the browser (same composition the mp4 renders from). Client-only.
const LiveFilm = dynamic(() => import("./LiveFilm").then((m) => m.LiveFilm), { ssr: false });

// A shot is ~one bar (~2.5s), so a reel of N seconds holds ~N/2.5 shots. This MUST match the
// engine's shotsForSeconds() (src/story/trim.ts) — it was 1.7 here, which offered ~50% more slots
// than the cut could hold (53 vs 36 at 90s) and made the reel run long.
const AVG_SHOT_SEC = 2.5;
const capFor = (len: number) => Math.max(6, Math.round(Math.max(12, len) / AVG_SHOT_SEC));
// Instagram Reels won't accept a video over 90 seconds. Your own picks EXTEND the reel (the AI's
// shots give way to make room), so it's possible to push past what you can actually post — say so
// rather than letting it be discovered at upload. Mirrors MAX_REEL_SEC in src/story/trim.ts.
const MAX_REEL_SEC = 90;
const MAX_REEL_SHOTS = Math.round(MAX_REEL_SEC / AVG_SHOT_SEC);

const A = "#5CE6C0", A2 = "#9B8CFF", AMBER = "#F5B85C";
// Length lives INSIDE the moments sheet — reel length and shot count are the same decision
// (a shot is ~one bar, ~2.5s), so choosing them in two places just hid the relationship.
// The design canvas's four editor tools: ▦ Shots · ★ Highlight · ♪ Music · ✎ Title. "Shots" is
// not a sheet — it opens the full-screen picker, where length now lives too (the reel's length IS
// its shot count). Export quality left the editor with them: the design treats it as a fact of the
// download, so it sits next to the download button on the reel.
type Tool = "music" | "highlight" | "zoom" | "title" | null;

// Soundtrack modes: AI destination-match · pick an exact track · bring your own.
const MODES = [{ k: "ai", label: "AI pick" }, { k: "track", label: "From our list" }, { k: "upload", label: "Your own track" }];

const OWN = "__own";   // previewId for the user's own uploaded track

export function EditorView({ jobId, job, previewUrl, film, updating, updatingLabel, queued, updatingError, onDismissError, onUnstaged, length, setLength, quality, setQuality, vibe, setVibe, customMusic, setCustomMusic, trackId, setTrackId, endLine, setEndLine, openLine, setOpenLine, pendingPhotos, applied, onExport, onReroll, onMoments, onAddPhotos }: {
  jobId: string; job: Job | null;
  // The rendered preview mp4 — the ONLY preview engine. Bumped by CreateFlow when a re-roll's
  // fresh render lands (never on routine polls, so playback doesn't snap to 0).
  previewUrl: string | null;
  /** A re-roll's NEW cut, compiled but not yet rendered — played live in place of the old mp4. */
  film?: FilmData | null;
  // A re-roll is re-rendering right now: keep playing the old cut, show the "updating" pill.
  updating: boolean;
  /** Another update is parked behind this one (Update pressed mid-update). */
  queued?: boolean;
  // What that re-roll is doing, when it's more than a re-cut (e.g. folding in added photos).
  updatingLabel?: string | null;
  updatingError?: string | null;
  onDismissError?: () => void;
  length: number; setLength: (n: number) => void; quality: string; setQuality: (q: string) => void;
  vibe: string; setVibe: (v: string) => void; customMusic: string | null; setCustomMusic: (m: string | null) => void;
  trackId: string | null; setTrackId: (id: string | null) => void;
  endLine: string; setEndLine: (s: string) => void; openLine: string; setOpenLine: (s: string) => void; pendingPhotos: number;
  // What the current reel was generated with — owned by CreateFlow (persisted per job), NOT
  // captured at mount: after a refresh restores pending edits, mount-capture would baptize them
  // as "applied" and the Re-roll button would wrongly stay asleep.
  applied: { length: number; vibe: string; customMusic: string | null; trackId: string | null; endLine: string; openLine: string; musicStart: number | null };
  priceLabel: string; onExport: () => void; onReroll: (edits: { exclude: string[]; pin: string[]; order?: string[]; highlights?: string[]; mode?: "director" | "story"; musicStartSec?: number; lengthSec?: number; vibe?: string; customMusic?: string; trackId?: string; feature?: string; openLine?: string; endLine?: string; closingOnly?: boolean; merge?: boolean; zoomFocus?: Record<string, { x: number; y: number }> }) => void;
  onMoments: (n: number) => void;
  onAddPhotos: (files: File[], onProgress?: (done: number, total: number) => void) => Promise<void>;
  // A staged upload was removed — CreateFlow decrements its pending count.
  onUnstaged: () => void;
}) {
  const [grid, setGrid] = useState<GridItem[]>([]);
  // DIRECTOR MODE: the reel is `order` — ids in play order — and the engine keeps it verbatim.
  // `sel` is derived from it so the budget/zoom code below reads as before. The stars are the
  // highlights (first = the drop; each lands on a musical accent). `applied*` = what the server
  // last rendered, the baseline `dirty` diffs against.
  const [order, setOrder] = useState<string[]>([]);
  const sel = useMemo(() => new Set(order), [order]);
  const appliedOrder = useRef<string[]>([]);
  const [stars, setStars] = useState<string[]>([]);
  const appliedStars = useRef<string[]>([]);
  // TAP-TO-FOCUS: mediaId -> the point tapped. Hydrated from the grid below (the server already
  // knows what was saved), and `appliedZoomFocus` is the baseline to diff against for `dirty` —
  // same shape as `appliedFeature`, so changing a zoom point alone still arms Re-roll.
  const [zoomFocus, setZoomFocus] = useState<Record<string, { x: number; y: number }>>({});
  const appliedZoomFocus = useRef<Record<string, { x: number; y: number }>>({});
  const [zooming, setZooming] = useState<GridItem | null>(null);   // the shot the tap-to-focus screen is open on
  const [tracks, setTracks] = useState<Track[]>([]);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [uploadingMusic, setUploadingMusic] = useState(false);
  const [uploadErr, setUploadErr] = useState<string | null>(null);
  // LISTEN TO YOUR OWN TRACK. The file you just picked plays locally (no round trip, works before
  // the upload finishes); a song already on the reel streams from the API's music-audio route.
  const [ownUrl, setOwnUrl] = useState<string | null>(null);
  useEffect(() => () => { if (ownUrl) URL.revokeObjectURL(ownUrl); }, [ownUrl]);
  // WHERE YOUR SONG STARTS. null = untouched this visit (the reel keeps its current start).
  const [musicStart, setMusicStart] = useState<number | null>(null);
  const [ownDur, setOwnDur] = useState(0);
  const musicChanged = vibe === "upload" && musicStart != null && musicStart !== (applied.musicStart ?? 0);
  const [adding, setAdding] = useState(false);
  const [addErr, setAddErr] = useState<string | null>(null);
  // ADDING IS TWO STEPS, AND BOTH TAKE TIME. Showing the strip between them meant the photos sat at
  // the front looking unplaced while the model was still deciding — indistinguishable from failure.
  // Upload → place → then reveal the list, with the reel bar hidden until it can tell the truth.
  // `files` matters: the exit test has to watch THE PHOTOS JUST ADDED. Watching "all staged" ended
  // the placing phase immediately, because photos added earlier already had their answer.
  const [addPhase, setAddPhase] = useState<{ stage: "upload" | "placing"; done: number; total: number; files: string[]; since: number } | null>(null);
  // Photos the user re-picked to RESURFACE (they were hidden as duplicates). The server grid still
  // calls them greyed, so a refetch would hide them again — re-apply after every load.
  const revivedIds = useRef<Set<string>>(new Set());
  const [shotsOpen, setShotsOpen] = useState(false);
  // The cut in play order — exactly `order`, as grid items (an added photo plays where you put it).
  const reelOrder = useMemo(() => {
    const byId = new Map(grid.map((g) => [g.mediaId, g]));
    return order.map((id) => byId.get(id)).filter((g): g is GridItem => !!g);
  }, [grid, order]);
  // One-time "these are yours to change" nudge. Dismisses on the first tool tap, or after a while.
  const [hint, setHint] = useState(true);
  useEffect(() => { const t = setTimeout(() => setHint(false), 8000); return () => clearTimeout(t); }, []);

  // Immersive UI state
  const [tool, setTool] = useState<Tool>(null);
  const [momentsView, setMomentsView] = useState<"top" | "closure">("top");
  const [soundHint, setSoundHint] = useState(true); // one-time "tap for sound" nudge
  useEffect(() => { const t = setTimeout(() => setSoundHint(false), 6000); return () => clearTimeout(t); }, []);
  const [playhead, setPlayhead] = useState(0);    // 0..1
  const [curTime, setCurTime] = useState("0:00");
  const videoRef = useRef<HTMLVideoElement>(null);
  // THE TRANSPORT DRIVES WHICHEVER IS ON THE CANVAS — the mp4, or the live cut through the engine's
  // player (which hands over play/seek via onReady and reports the playhead via onFrame). Before
  // this, the scrubber went dead the moment the live cut appeared.
  const liveApi = useRef<{ toggle(): void; seek(f: number): void } | null>(null);
  const onLiveReady = useCallback((a: { toggle(): void; seek(f: number): void } | null) => { liveApi.current = a; }, []);
  const lastFrameTick = useRef(-1);
  const onLiveFrame = useCallback((frame: number, total: number, fps: number) => {
    const tick = Math.floor(frame / 8);                     // ~4Hz, like the <video>'s timeupdate
    if (tick === lastFrameTick.current) return;
    lastFrameTick.current = tick;
    setPlayhead(total > 1 ? frame / (total - 1) : 0);
    const sec = frame / fps;
    setCurTime(`${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`);
  }, []);
  // THE CANVAS IS MEASURED: the 9:16 reel sits framed in whatever is left between the header and
  // the tools — never under them, and nothing is ever drawn over it.
  const stageRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = stageRef.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => setStage({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The mp4 to play. CreateFlow bumps `previewUrl` only on editor entry and when a re-roll's
  // fresh render lands — so routine job polls never reload the <video> mid-watch.
  const previewSrc = previewUrl ?? job?.preview_url ?? null;
  // Sound on by default here too — you're judging a cut, and a beat-synced cut without its track
  // can't be judged. Falls back to muted wherever the browser refuses (see useReelSound).
  const { muted, blocked, playing, setPlaying, toggleSound } = useReelSound(videoRef, previewSrc);

  // Honest-ish progress for the in-place re-roll (re-cut ~20s + render ~60-90s): an eased creep
  // toward 95% over the typical duration. It never claims done — the bar completes only when the
  // fresh mp4 actually swaps in (updating flips false), so it can't lie, just pace expectation.
  const [updPct, setUpdPct] = useState(0);
  useEffect(() => {
    if (!updating) { setUpdPct(0); return; }
    const t0 = Date.now();
    const id = setInterval(() => {
      const el = (Date.now() - t0) / 1000;
      setUpdPct(Math.min(95, Math.round(100 * (1 - Math.exp(-el / 45)))));
    }, 500);
    return () => clearInterval(id);
  }, [updating]);

  // (Re)load the shot grid — on mount, after an in-place re-roll (the fresh render bumps
  // `previewUrl`), and whenever the number of STAGED photos changes.
  //
  // That last dependency is the fix for "I added 12 photos and they weren't on the bar until I
  // refreshed". Adding photos doesn't re-roll — the uploads sit staged on the server, which puts
  // them at the FRONT of the strip — but nothing here re-fetched, so the strip kept rendering the
  // list from before the upload. A hard refresh was the only way to see your own photos, which is
  // exactly the bug we thought we'd fixed twice before by other means.
  // Mirrors `updating` for the grid fetch below without making it a dependency.
  const updatingRef = useRef(updating);
  useEffect(() => { updatingRef.current = updating; }, [updating]);
  useEffect(() => {
    api.getGrid(jobId).then((g) => {
      const g2 = revivedIds.current.size
        ? g.map((x) => (revivedIds.current.has(x.mediaId) ? { ...x, greyed: false, dropReason: undefined } : x))
        : g;
      const real = g2.filter((x) => !x.greyed || x.included);
      setGrid(real);
      // A RE-ROLL IN FLIGHT: the server grid is still the PREVIOUS cut (select.ts rewrites it in a
      // few seconds), and CreateFlow has just cleared the persisted edits because they are now
      // being applied. Taking that grid's order here put the OLD order back on the strip the moment
      // the user pressed Re-roll — "the order was changed from what I saw" (2026-10-31). Refresh the
      // tiles, keep the order and stars as tapped; the fresh grid lands with the fresh mp4.
      if (updatingRef.current) return;
      // Staged uploads are shown but excluded from the selection: they have no media id yet, so
      // they can't be pinned — they join the reel automatically on the next re-roll.
      // Staged uploads start SELECTED — they were added on purpose — and are toggleable like any
      // other tile; their ids are filtered out of pin/exclude (they aren't real media ids yet).
      // The grid comes back in PLAY order for a director reel (select.ts sorts it), chronological
      // for an older AI cut — either way, the included tiles in grid order are the reel as rendered.
      const served = real.filter((x) => x.included).map((x) => x.mediaId);
      let base = [...served];
      // The baseline is the REEL as rendered — staged uploads are shown selected but are not in it
      // yet (they need a merge), so they stay out of the baseline and are counted as pending below.
      const stagedNow = new Set(real.filter((x) => x.staged).map((x) => x.mediaId));
      appliedOrder.current = served.filter((id) => !stagedNow.has(id));
      {
        const starred = real.filter((x) => x.highlight || x.isDrop).map((x) => x.mediaId);
        setStars(starred); appliedStars.current = starred;
      }
      {
        const zf: Record<string, { x: number; y: number }> = {};
        for (const it of real) if (it.zoom_focus) zf[it.mediaId] = it.zoom_focus;
        setZoomFocus(zf); appliedZoomFocus.current = zf;
      }
      // Re-apply tile/★ edits made before a refresh or Android tab discard — they weren't
      // re-rolled yet, so the server grid doesn't know them. Ids are validated against the
      // current grid (adding photos renumbers ids; stale ids just fall away).
      try {
        const raw = localStorage.getItem(`tr-sel-${jobId}`);
        if (raw) {
          const d = JSON.parse(raw);
          if (Date.now() - (d.t ?? 0) <= 24 * 3600e3) {
            const ids = new Set(real.map((x) => x.mediaId));
            if (Array.isArray(d.order)) base = (d.order as string[]).filter((id) => ids.has(id));
            if (Array.isArray(d.stars)) setStars((d.stars as string[]).filter((id) => ids.has(id)));
          } else localStorage.removeItem(`tr-sel-${jobId}`);
        }
      } catch { /* private mode */ }
      setOrder(base);
    }).catch(() => {});
  }, [jobId, previewUrl, pendingPhotos]);

  // Poll while any just-added photo is still unplaced: the placement pass runs on the server the
  // moment the upload lands, and without this its answer would only surface on the next re-roll.
  const [placeTick, setPlaceTick] = useState(0);
  useEffect(() => {
    const waiting = grid.some((g) => g.staged && !g.placed_after);
    // ~3 minutes. It used to give up after 60s while the pass took 73 — so the strip kept showing
    // the photos at the front and the only honest conclusion was "placement doesn't work".
    if (!waiting || placeTick > 45) return;
    const t = setTimeout(() => setPlaceTick((n) => n + 1), 4000);
    return () => clearTimeout(t);
  }, [grid, placeTick]);
  useEffect(() => {
    if (!placeTick) return;
    api.getGrid(jobId).then((g) => {
      // TAKE THE SERVER'S ORDER, don't merge fields into the old one. Merging updated each tile's
      // placement but left it sitting where it was — so the model found the right moment, the tile
      // knew its day, and it still sat at the front of the strip. The server list is already
      // sorted with placed uploads slotted into the trip; that ordering IS the answer.
      setGrid(revivedIds.current.size
        ? g.map((x) => (revivedIds.current.has(x.mediaId) ? { ...x, greyed: false, dropReason: undefined } : x))
        : g);
    }).catch(() => {});
  }, [placeTick, jobId]);

  useEffect(() => {
    if (addPhase?.stage !== "placing") return;
    const mine = grid.filter((g) => g.staged && addPhase.files.includes(g.file || ""));
    const answered = mine.filter((g) => g.placed_after).length;
    // Done when every new photo has an answer — or after 45s, because the model is allowed to
    // decline one and nobody should stare at a bar waiting for a verdict that will never come.
    if ((mine.length === addPhase.files.length && answered === mine.length) || Date.now() - addPhase.since > 45_000) {
      setAddPhase(null);
      return;
    }
    if (answered !== addPhase.done) setAddPhase({ ...addPhase, done: answered });
  }, [grid, placeTick, addPhase]);

  useEffect(() => { onMoments(sel.size); }, [sel, onMoments]);

  // Persist the UNAPPLIED tile/★ edits (the diff vs the server grid). CreateFlow clears this
  // the moment a re-roll applies them.
  useEffect(() => {
    if (!grid.length) return;
    const orderChanged = JSON.stringify(order) !== JSON.stringify(appliedOrder.current);
    const starsChanged = JSON.stringify(stars) !== JSON.stringify(appliedStars.current);
    try {
      if (orderChanged || starsChanged)
        localStorage.setItem(`tr-sel-${jobId}`, JSON.stringify({ t: Date.now(), order, stars }));
      else localStorage.removeItem(`tr-sel-${jobId}`);
    } catch { /* private mode */ }
  }, [grid, order, stars, jobId]);

  // Load the track catalog the first time the "From our list" mode is opened.
  useEffect(() => { if (vibe === "track" && !tracks.length) api.listTracks().then(setTracks).catch(() => {}); }, [vibe, tracks.length]);

  // Track-preview audio (one at a time); stop it when leaving the list.
  function stopPreview() { const a = audioRef.current; if (a) { a.pause(); a.currentTime = 0; } setPreviewId(null); }
  // The own-track source: the local file if picked this session, else the reel's own soundtrack
  // when that IS the uploaded song.
  const ownSrc = ownUrl ?? (customMusic && customMusic === applied.customMusic && applied.vibe === "upload" ? `${API_BASE}/jobs/${jobId}/music-audio` : null);
  // The track's length, for the start slider — read off the file (local or streamed), no server call.
  useEffect(() => {
    if (!ownSrc) { setOwnDur(0); return; }
    const probe = new Audio(); probe.preload = "metadata"; probe.src = ownSrc;
    probe.onloadedmetadata = () => setOwnDur(isFinite(probe.duration) ? probe.duration : 0);
    return () => { probe.src = ""; };
  }, [ownSrc]);
  const mmss = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
  function togglePreview(id: string) {
    const a = audioRef.current ?? (audioRef.current = new Audio());
    if (previewId === id) { stopPreview(); return; }
    const src = id === OWN ? ownSrc : api.trackAudioUrl(id);
    if (!src) return;
    a.src = src; a.currentTime = id === OWN ? (musicStart ?? applied.musicStart ?? 0) : 0;   // hear what the reel opens on
    a.play().then(() => setPreviewId(id)).catch(() => setPreviewId(null));
    a.onended = () => setPreviewId(null);
  }
  useEffect(() => { stopPreview(); }, [vibe]);
  useEffect(() => () => { const a = audioRef.current; if (a) a.pause(); }, []);
  useEffect(() => { if (tool !== "music") stopPreview(); }, [tool]);

  // Transport wired to the preview <video>.
  function togglePlay() {
    if (film && liveApi.current) { liveApi.current.toggle(); return; }
    const v = videoRef.current; if (!v) return;
    if (v.paused) { v.play().catch(() => {}); setPlaying(true); } else { v.pause(); setPlaying(false); }
  }
  function toggleMute() {
    setSoundHint(false);
    toggleSound();
  }
  function onVideoTime() {
    const v = videoRef.current; if (!v || !v.duration) return;
    setPlayhead(v.currentTime / v.duration);
    setCurTime(`${Math.floor(v.currentTime / 60)}:${String(Math.floor(v.currentTime % 60)).padStart(2, "0")}`);
  }
  function scrub(e: React.MouseEvent<HTMLDivElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    if (film && liveApi.current) { liveApi.current.seek(f); setPlayhead(f); return; }
    const v = videoRef.current;
    if (v && v.duration) { v.currentTime = f * v.duration; setPlayhead(f); }
  }

  const cap = capFor(length);
  // What the user actually ADDED — a tile they turned on that the AI had left out. `sel` starts as
  // the AI's own cut, so counting all of it as "yours" claimed an 84-shot / 210s reel on a normal
  // job and made the 90s cap unreachable. This mirrors reroll() exactly: only these become pins.
  const staged = grid.filter((g) => g.staged).length;
  const yours = grid.filter((g) => !g.included && sel.has(g.mediaId)).length;
  const dropped = grid.filter((g) => g.included && !sel.has(g.mediaId)).length;
  // WHAT THE REEL WILL ACTUALLY BE, stated the way the pipeline decides it (select.ts): once the
  // tiles have been touched, `pin` carries the whole selection and the reel is EXACTLY those shots
  // with no AI fill; untouched, the AI gets its own budget for the chosen length.
  //
  // This used to read `cap + yours`, which double-counted: every shot not in the last render
  // counts as "yours", so growing a 30s reel to 60s (the AI adding 12 of its own next picks)
  // reported "36 shots · ~90s" for a 24-shot 60s reel.
  const gridTouched = grid.some((g) => !g.staged && g.included !== sel.has(g.mediaId));
  const shotCount = gridTouched ? Math.min(sel.size, MAX_REEL_SHOTS) : cap;
  const projSec = Math.round(shotCount * AVG_SHOT_SEC);
  const overCap = shotCount > cap;
  const unpostable = projSec > MAX_REEL_SEC;   // more of your picks than Reels will take
  const noRoom = false;   // the AI keeps its own budget now, so the user can never crowd out the arc
  // A re-ordered reel is an unapplied edit like a toggled tile; so is a changed star set or zoom
  // point (shallow JSON compare — small per-shot lists, not worth a deep-equal helper).
  const stagedIds = useMemo(() => new Set(grid.filter((g) => g.staged).map((g) => g.mediaId)), [grid]);
  const gridChanged = gridTouched || JSON.stringify(order.filter((id) => !stagedIds.has(id))) !== JSON.stringify(appliedOrder.current);
  const featureChanged = JSON.stringify(stars) !== JSON.stringify(appliedStars.current);
  const zoomChanged = JSON.stringify(zoomFocus) !== JSON.stringify(appliedZoomFocus.current);
  // Staged uploads count as pending on EVERY device: `pendingPhotos` is this browser's own count,
  // but the server's grid knows about photos added from another phone (two devices on one reel,
  // 2026-10-31) — without this they sat selected forever and a plain re-cut never folded them in.
  const dirty = pendingPhotos > 0 || staged > 0 || length !== applied.length || vibe !== applied.vibe || customMusic !== applied.customMusic || trackId !== applied.trackId || endLine !== applied.endLine || openLine !== applied.openLine || gridChanged || featureChanged || zoomChanged || musicChanged;
  const closingOnly = dirty && endLine.trim() !== "" && endLine !== applied.endLine &&
    pendingPhotos === 0 && length === applied.length && vibe === applied.vibe &&
    customMusic === applied.customMusic && trackId === applied.trackId && openLine === applied.openLine && !gridChanged && !featureChanged && !zoomChanged && !musicChanged;

  // Tap: in → out (and un-starred), out → next in the order.
  function toggle(it: GridItem) {
    const wasOn = sel.has(it.mediaId);
    setOrder((o) => (o.includes(it.mediaId) ? o.filter((id) => id !== it.mediaId) : [...o, it.mediaId]));
    if (wasOn) setStars((st) => st.filter((id) => id !== it.mediaId));
  }
  // ★: toggle a highlight (a starred shot is always in the reel).
  function setMoment(id: string) {
    setStars((st) => (st.includes(id) ? st.filter((x) => x !== id) : [...st, id]));
    setOrder((o) => (o.includes(id) ? o : [...o, id]));
  }
  async function reroll() {
    if (!dirty) return;
    // A NEW tile turned off means "don't add it" — drop those uploads before the re-cut runs.
    await applyStagedDeselections();
    const exclude = grid.filter((g) => !g.staged && g.included && !sel.has(g.mediaId)).map((g) => g.mediaId);
    // DIRECTOR MODE: the order IS the reel, every re-roll. Staged uploads have no real id yet —
    // they are folded in by the re-plan and join at the end.
    const playOrder = order.filter((id) => !stagedIds.has(id));
    const highlights = playOrder.filter((id) => stars.includes(id));
    // THE BASELINE MOVES NOW, not when the mp4 lands ~90s later. Until it did, the editor read as
    // dirty for the whole update (order ≠ the previous grid's order), so the Update button stayed
    // armed mid-render — and pressing it earned a 409. What is being applied IS the new baseline;
    // the grid refetch after the render only confirms it. Edits made meanwhile re-arm it (and queue).
    appliedOrder.current = playOrder; appliedStars.current = highlights; appliedZoomFocus.current = zoomFocus;
    setGrid((g) => g.map((x) => (x.staged ? x : { ...x, included: sel.has(x.mediaId) })));
    onReroll({ exclude, pin: playOrder, order: playOrder, highlights, mode: "director", merge: staged > 0, lengthSec: length, vibe, customMusic: vibe === "upload" ? customMusic ?? undefined : undefined, trackId: vibe === "track" ? trackId ?? undefined : undefined, feature: highlights[0], openLine, endLine, closingOnly, zoomFocus,
      musicStartSec: vibe === "upload" && musicStart != null ? musicStart : undefined });
  }
  async function onPickMusic(file: File) {
    stopPreview();
    setOwnUrl(URL.createObjectURL(file));
    setUploadingMusic(true); setUploadErr(null); setCustomMusic(null);
    try {
      const safe = ("upload-" + file.name).replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.[^.]*$/, "") + ".mp3";
      const { upload_url } = await api.uploadMusic(jobId, safe);
      await api.putToS3(upload_url, file, "audio/mpeg");
      setCustomMusic(safe);
    } catch (e) { setUploadErr(e instanceof Error ? e.message : "upload failed"); }
    finally { setUploadingMusic(false); }
  }
  const [addNote, setAddNote] = useState<string | null>(null);
  // ENLARGE ON DEMAND. A 76px tile isn't enough to be sure which shot you're picking (especially
  // with several near-identical photos from the same moment). Press and hold any tile to see it
  // big; release anywhere to go back. A long-press can't be confused with a tap-to-select, and it
  // adds no icon to a tile that already carries ★ and ×.
  const [zoom, setZoom] = useState<GridItem | null>(null);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  const startPress = (g: GridItem) => {
    longPressed.current = false;
    pressTimer.current = setTimeout(() => { longPressed.current = true; setZoom(g); }, 450);
  };
  const endPress = () => { if (pressTimer.current) clearTimeout(pressTimer.current); pressTimer.current = null; };
  // Tapping a NEW (staged) tile UN-ADDS it — it hasn't touched the reel yet, so this just drops
  // the upload. Optimistic: the tile goes immediately, and the pending count follows.
  async function unstage(g: GridItem) {
    setGrid((cur) => cur.filter((x) => x.mediaId !== g.mediaId));
    setAddNote(`Removed ${g.file ?? "photo"}`);
    try { await api.removeStaged(jobId, g.file ?? ""); onUnstaged(); }
    catch { setAddErr("couldn't remove that photo"); }
  }
  // Turning a NEW tile off means "don't fold this one in" — applied when the re-roll runs, so the
  // tile stays visible and re-selectable until then.
  async function applyStagedDeselections() {
    const off = grid.filter((g) => g.staged && !sel.has(g.mediaId));
    for (const g of off) {
      try { await api.removeStaged(jobId, g.file ?? ""); onUnstaged(); } catch { /* keep going */ }
    }
  }
  async function pickAdd(files: File[]) {
    const pics = files.filter((f) => f.type.startsWith("image/") || f.type.startsWith("video/") || /\.(jpe?g|png|heic|webp|mp4|mov)$/i.test(f.name));
    if (!pics.length) { setAddErr("Pick some photos or videos."); return; }
    // ALREADY HERE? Don't upload it twice — but never silently swallow the tap either. A photo can
    // already be in the trip yet HIDDEN (the dedup greys the losing copy) or simply not chosen; the
    // old code just said "skipped", so a photo the user could neither see nor add was a dead end.
    // Re-picking it now RESURFACES it: un-hidden, selected, and pinned by the next re-roll.
    const byName = new Map(grid.map((g) => [(g.file || "").toLowerCase(), g]));
    const fresh: File[] = [];
    const revived: string[] = [];
    for (const f of pics) {
      const g = byName.get(f.name.toLowerCase());
      if (!g) { fresh.push(f); continue; }
      revived.push(g.mediaId);
    }
    if (revived.length) {
      revived.forEach((id) => revivedIds.current.add(id));
      setGrid((cur) => cur.map((g) => (revived.includes(g.mediaId) ? { ...g, greyed: false, dropReason: undefined } : g)));
      setOrder((cur) => [...cur, ...revived.filter((id) => !cur.includes(id))]);
    }
    setAddNote(revived.length
      ? `${revived.length} photo${revived.length > 1 ? "s were" : " was"} already in your trip — added back to the reel`
      : null);
    if (!fresh.length) { setAddErr(null); return; }
    setAddErr(null); setAdding(true);
    const names = fresh.map((f) => f.name);
    setAddPhase({ stage: "upload", done: 0, total: fresh.length, files: names, since: Date.now() });
    try {
      await onAddPhotos(fresh, (done, total) => setAddPhase((p) => (p ? { ...p, stage: "upload", done, total } : p)));
      setAddPhase({ stage: "placing", done: 0, total: fresh.length, files: names, since: Date.now() });
    } catch (e) {
      setAddErr(e instanceof Error ? e.message : "couldn’t add photos");
      setAddPhase(null);
    }
    setAdding(false);
  }

  const picked = tracks.find((t) => t.id === trackId);
  const sheetTitle = { music: "Soundtrack", highlight: "Highlights", zoom: "Zoom in", title: "Title & outro" }[tool ?? "music"];

  // ── styles ────────────────────────────────────────────────────────────────
  const glassChip: React.CSSProperties = { fontFamily: "var(--mono)", fontSize: 9.5, color: "rgba(255,255,255,.7)", background: "rgba(0,0,0,.35)", backdropFilter: "blur(8px)", padding: "5px 10px", borderRadius: 99 };
  const circleBtn: React.CSSProperties = { width: 32, height: 32, borderRadius: "50%", background: "rgba(0,0,0,.4)", backdropFilter: "blur(8px)", border: "1px solid rgba(255,255,255,.15)", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: "#fff", fontSize: 16, flex: "none" };
  // Straight from the canvas: a fixed-width icon-over-label column, four of them spread across the
  // bar. (They used to be value chips — "♪ Chill Sunset", "24 shots · 60s" — which read fine but is
  // not the design, and the widths jumped every time the value changed.)
  const toolBtn = (on: boolean): React.CSSProperties => ({ flex: "1 1 0", minWidth: 0, maxWidth: 58, display: "flex", flexDirection: "column", alignItems: "center", gap: 3, padding: "9px 0", borderRadius: 13, cursor: "pointer", transition: ".18s", backdropFilter: "blur(10px)", ...(on ? { background: "rgba(255,255,255,.92)", color: "#0a0c0f" } : { background: "rgba(0,0,0,.38)", border: "1px solid rgba(255,255,255,.14)", color: "#fff" }) });
  const toolIcon: React.CSSProperties = { fontSize: 17, lineHeight: 1 };
  const toolLabel: React.CSSProperties = { fontSize: 9, fontWeight: 600 };
  // The track currently on the reel, in plain words: AI's pick, an uploaded track, or a chosen one.
  const musicLabel = vibe === "upload" ? "Your track"
    : vibe === "track" ? (tracks.find((t) => t.id === trackId)?.title ?? "Chosen")
    : "AI pick";
  const openTool = (t: Tool) => { setHint(false); setTool(tool === t ? null : t); };
  const seg = (on: boolean): React.CSSProperties => ({ flex: 1, textAlign: "center", padding: "9px 6px", borderRadius: 9.5, fontSize: 12.5, cursor: "pointer", transition: ".16s", whiteSpace: "nowrap", ...(on ? { background: "rgba(255,255,255,.92)", color: "#0a0c0f", fontWeight: 700 } : { color: "rgba(255,255,255,.6)", fontWeight: 500 }) });
  // A LONGER REEL SHOULD FILL ITSELF. Changing the length used to move a number and nothing else:
  // the tiles stayed exactly as they were, so "make it 60s" produced the same 12 shots and the user
  // had to go and find 12 more by hand. The planner already ranked every photo it considered
  // (`ai_rank` — its cut, then the reserve it kept back), so growing the reel now adds the shots it
  // would have added, and the user adjusts from there.
  //
  // It only ever ADDS. Shortening keeps every pick — they made those choices deliberately, and the
  // budget line already says a long selection runs past the preset.
  function growToLength(next: number) {
    setLength(next);
    const cap = Math.min(capFor(next), MAX_REEL_SHOTS);
    const room = cap - sel.size;
    if (room <= 0) return;
    const candidates = grid
      .filter((g) => !g.staged && !sel.has(g.mediaId) && g.ai_rank != null && !g.greyed)
      .sort((a, b) => (a.ai_rank ?? 1e9) - (b.ai_rank ?? 1e9))
      .slice(0, room);
    if (!candidates.length) return;
    setOrder((prev) => [...prev, ...candidates.map((g) => g.mediaId).filter((id) => !prev.includes(id))]);
    console.debug(`length ${next}s: the AI added ${candidates.length} more shot(s)`);
  }

  const segCard = (on: boolean): React.CSSProperties => ({ flex: 1, textAlign: "center", borderRadius: 12, padding: "13px 4px", cursor: "pointer", transition: ".16s", ...(on ? { background: "rgba(92,230,192,.12)", border: `1px solid rgba(92,230,192,.45)`, color: A } : { background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.08)", color: "rgba(255,255,255,.65)" }) });

  // The reel's own aspect (9:16 unless the film says otherwise), fitted to the measured stage.
  const ratio = film && film.width && film.height ? film.width / film.height : 9 / 16;
  const canvasW = Math.floor(Math.min(stage.w, stage.h * ratio));
  const canvasH = Math.floor(canvasW / ratio);
  // UPDATE applies your changes and keeps you here (the new cut plays live within seconds). DONE
  // leaves for the reel — applying any changes on the way out, so nothing is ever lost. "Re-roll"
  // is gone: it sounded like dice, and next to Done nobody knew which to press (2026-10-31).
  const updateLabel = updating ? (queued ? "Queued — applies next" : dirty ? "↻ Update the reel" : "Updating…") : "↻ Update the reel";
  const canUpdate = dirty && !(updating && queued);

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 60, background: "#07080a", display: "flex", justifyContent: "center" }}>
      <div style={{ position: "relative", width: "100%", maxWidth: 480, height: "100dvh", overflow: "hidden", display: "flex", flexDirection: "column" }}>

        {/* PRESS-AND-HOLD PREVIEW. Full-bleed look at the shot under your finger, with its state
            spelled out — 76px tiles can't settle "is this the one I want?" on their own. */}
        {shotsOpen && (
          <ShotsPicker
            grid={grid} order={order} stars={stars} adding={adding}
            cap={Math.min(capFor(length), MAX_REEL_SHOTS)}
            isChat={!!job?.id}
            length={length} onLength={growToLength}
            budget={
              <>
                <div style={{ display: "flex", alignItems: "baseline", gap: 7 }}>
                  <span data-testid="shot-budget" style={{ fontFamily: "var(--mono)", fontSize: 12.5, fontWeight: 700, color: unpostable ? "#ff8080" : overCap ? AMBER : "#fff" }}>{shotCount} shots · ~{projSec}s + outro</span>
                  {overCap && !unpostable && <span style={{ fontSize: 10, color: AMBER }}>+{yours} yours · longer than {length}s</span>}
                </div>
                {!unpostable && (() => {
                  const target = Math.min(capFor(length), MAX_REEL_SHOTS);
                  const room = target - sel.size;
                  return (
                    <div data-testid="shot-room" style={{ fontSize: 10.5, fontWeight: 600, color: room > 0 ? A : AMBER, marginTop: 2 }}>
                      {gridChanged
                        ? `Your ${sel.size} photo${sel.size === 1 ? "" : "s"} — that's the reel (~${Math.round(sel.size * AVG_SHOT_SEC)}s)`
                        : room > 0
                        ? `You can add ${room} more photo${room > 1 ? "s" : ""} — or the AI picks them for you`
                        : room === 0
                        ? (length >= MAX_REEL_SEC
                          ? "Full — 90s is Instagram's max. Turn one off to swap another in."
                          : `A ${length}s reel is full — extra picks make it run longer`)
                        : length >= MAX_REEL_SEC
                        ? `Remove ${-room} photo${room < -1 ? "s" : ""} — 90s is Instagram's max`
                        : `Remove ${-room} photo${room < -1 ? "s" : ""} to fit ${length}s — or keep them and it runs longer`}
                    </div>
                  );
                })()}
                {unpostable && (
                  <div style={{ fontSize: 10.5, color: "#ff8080", marginTop: 2, lineHeight: 1.45 }}>
                    Over Instagram’s 90s limit. Drop {Math.ceil((projSec - MAX_REEL_SEC) / AVG_SHOT_SEC)} photo{Math.ceil((projSec - MAX_REEL_SEC) / AVG_SHOT_SEC) > 1 ? "s" : ""} to post it as a Reel.
                  </div>
                )}
              </>
            }
            note={
              (addErr || pendingPhotos > 0 || staged > 0) ? (
                <div data-testid="staged-note" style={{ fontSize: 10.5, marginBottom: 6, color: addErr ? "#ff6b6b" : A }}>
                  {addErr ?? `✓ ${Math.max(pendingPhotos, staged)} added — they join the end of the reel on the next update`}
                </div>
              ) : addNote ? (
                <div data-testid="add-note" style={{ fontSize: 10, marginBottom: 6, color: "rgba(255,255,255,.5)" }}>{addNote}</div>
              ) : null
            }
            backLabel="Close" doneLabel="Done"
            onBack={() => setShotsOpen(false)}
            onDone={() => setShotsOpen(false)}
            onAddPhotos={pickAdd}
            onOrder={(ids) => {
              // A staged upload tapped OUT is removed server-side too (it was never a real shot).
              for (const g of grid) if (g.staged && order.includes(g.mediaId) && !ids.includes(g.mediaId)) unstage(g);
              setOrder(ids);
              setStars((st) => st.filter((id) => ids.includes(id)));
            }}
            onStars={setStars}
          />
        )}
        {zoom && (
          <div data-testid="tile-zoom" onClick={() => setZoom(null)}
            style={{ position: "fixed", inset: 0, zIndex: 200, background: "rgba(4,6,9,.93)", backdropFilter: "blur(8px)", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14, padding: 20 }}>
            <img src={zoom.thumb_url ?? ""} alt="" style={{ maxWidth: "100%", maxHeight: "72vh", borderRadius: 14, boxShadow: "0 24px 70px rgba(0,0,0,.6)" }} />
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "rgba(255,255,255,.75)" }}>
              <span style={{ color: sel.has(zoom.mediaId) ? A : "rgba(255,255,255,.5)", fontWeight: 700 }}>
                {sel.has(zoom.mediaId) ? "✓ in your reel" : "not in the reel"}
              </span>
              {zoom.mine && <span style={{ color: A2 }}>· you added this</span>}
              {stars.includes(zoom.mediaId) && <span style={{ color: AMBER }}>· ★ highlight</span>}
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <div onClick={(e) => { e.stopPropagation(); toggle(zoom); }}
                style={{ padding: "11px 20px", borderRadius: 12, fontSize: 13, fontWeight: 700, cursor: "pointer",
                  ...(sel.has(zoom.mediaId)
                    ? { background: "rgba(255,255,255,.1)", color: "#fff", border: "1px solid rgba(255,255,255,.18)" }
                    : { background: A, color: "#04221d" }) }}>
                {sel.has(zoom.mediaId) ? "Remove from reel" : "Add to reel"}
              </div>
              <div onClick={() => setZoom(null)} style={{ padding: "11px 18px", borderRadius: 12, fontSize: 13, color: "rgba(255,255,255,.6)", border: "1px solid rgba(255,255,255,.12)", cursor: "pointer" }}>Close</div>
            </div>
          </div>
        )}

        {/* EDIT MODE. The reel sits FRAMED in the middle — a 9:16 canvas measured to fit between the
            header and the tools — instead of running full-bleed under them. Nothing is drawn over the
            picture: header, status line, transport and tools each get a row of their own ("the
            progress should not be on top of the images", 2026-10-31). */}
        <div style={{ position: "relative", zIndex: 2, flex: "none", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "calc(12px + env(safe-area-inset-top)) 16px 6px" }}>
          {/* Back = the reel you just came from. It used to jump to the home page, which is why
              the flow felt like it kept throwing you out. */}
          <div onClick={onExport} aria-label="Back to your reel" style={circleBtn}>‹</div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 13.5, fontWeight: 700, color: "#fff" }}>Editing</span>
            <div style={glassChip}>preview · watermarked</div>
          </div>
          <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
            {blocked && soundHint && (
              <div style={{ position: "absolute", right: 40, whiteSpace: "nowrap", fontFamily: "var(--mono)", fontSize: 10, fontWeight: 700, color: "#04221d", background: A, padding: "5px 9px", borderRadius: 99, boxShadow: "0 4px 14px rgba(92,230,192,.4)", animation: "tr-pulse 1.6s ease-in-out infinite" }}>Tap for sound →</div>
            )}
            <div onClick={toggleMute} aria-label={muted ? "Unmute soundtrack" : "Mute soundtrack"} title={muted ? "Tap for sound" : "Mute"} style={{ ...circleBtn, background: muted ? "rgba(92,230,192,.9)" : "rgba(0,0,0,.4)", color: muted ? "#04221d" : "#fff" }}>
              {muted
                ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M11 5 6 9H3v6h3l5 4V5z" /><path d="M17 9l4 6M21 9l-4 6" /></svg>
                : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 5 6 9H3v6h3l5 4V5z" /><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" /></svg>}
            </div>
          </div>
        </div>

        {/* THE CANVAS — the reel at its true framing, nothing on top of it. */}
        <div ref={stageRef} style={{ position: "relative", zIndex: 1, flex: 1, minHeight: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: "4px 16px" }}>
          {/* ALWAYS MOUNTED, sized once measured: useReelSound binds to the <video> the moment the src is
              known, and a canvas that waited for its measurement left it with no element — the hook
              never ran, so on a phone the unmuted autoplay was refused and the frame stayed black. */}
          <div data-testid="reel-canvas" style={{ position: "relative", ...(canvasW > 0 ? { width: canvasW, height: canvasH } : { width: "100%", height: "100%", opacity: 0 }), borderRadius: 16, overflow: "hidden", background: "#000", border: "1px solid rgba(255,255,255,.08)", boxShadow: "0 18px 60px rgba(0,0,0,.55)" }}>
              {film && (
                // THE NEW CUT, LIVE — compiled seconds after Update, played here through the engine's
                // own composition while the mp4 (~real time) renders behind it.
                <div data-testid="reel-preview-live" style={{ position: "absolute", inset: 0 }}>
                  <LiveFilm data={film} muted={muted} onPlayingChange={setPlaying} onFrame={onLiveFrame} onReady={onLiveReady} />
                </div>
              )}
              {previewSrc && !film && (
                // Keyed by src: an update's fresh render swaps the video IN PLACE — no screen change.
                <div key={previewSrc} data-testid="reel-preview" style={{ position: "absolute", inset: 0, transition: "opacity .3s", opacity: updating ? 0.7 : 1 }}>
                  <video ref={videoRef} src={previewSrc} autoPlay loop playsInline onClick={togglePlay} onTimeUpdate={onVideoTime} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", cursor: "pointer" }} />
                  {!playing && (
                    <div style={{ position: "absolute", top: "50%", left: "50%", transform: "translate(-50%,-50%)", width: 54, height: 54, borderRadius: "50%", background: "rgba(0,0,0,.45)", backdropFilter: "blur(8px)", display: "flex", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
                      <span style={{ width: 0, height: 0, borderLeft: "16px solid #fff", borderTop: "10px solid transparent", borderBottom: "10px solid transparent", marginLeft: 4 }} />
                    </div>
                  )}
                </div>
              )}
          </div>
        </div>

        {/* BELOW THE PICTURE: status · transport · tools — rows of their own. */}
        <div style={{ position: "relative", zIndex: 2, flex: "none", display: "flex", flexDirection: "column", padding: "8px 18px 0" }}>
          {updatingError && !updating && (
            <div data-testid="updating-error" onClick={onDismissError} style={{ marginBottom: 10, background: "rgba(26,10,12,.92)", border: "1px solid rgba(255,107,107,.45)", borderRadius: 12, padding: "10px 12px", cursor: "pointer" }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: "#ff9b9b", marginBottom: 2 }}>That edit didn’t go through</div>
              <div style={{ fontSize: 11.5, color: "rgba(255,255,255,.72)", lineHeight: 1.45 }}>{updatingError}</div>
              <div style={{ fontFamily: "var(--mono)", fontSize: 9.5, color: "rgba(255,255,255,.35)", marginTop: 4 }}>tap to dismiss</div>
            </div>
          )}
          {updating && (
            // THE WAIT, as one status line under the canvas — never a card over the film.
            <div data-testid="updating-pill" style={{ marginBottom: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                <span style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, fontWeight: 600, color: "#fff", minWidth: 0 }}>
                  <span style={{ flex: "none", width: 6, height: 6, borderRadius: "50%", background: A, animation: "tr-pulse 1s infinite" }} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {film ? "This is your new cut — the video file is still rendering" : updatingLabel ? `${updatingLabel}…` : updPct < 30 ? "Cutting your reel…" : "Rendering the new cut…"}
                  </span>
                </span>
                <span style={{ flex: "none", fontFamily: "var(--mono)", fontSize: 11, color: A, marginLeft: 10 }}>{updPct}%</span>
              </div>
              <div style={{ height: 3, borderRadius: 99, background: "rgba(255,255,255,.14)", overflow: "hidden" }}>
                <div style={{ height: "100%", borderRadius: 99, width: `${updPct}%`, background: "linear-gradient(90deg,#5CE6C0,#56D6F5)", transition: "width .5s ease" }} />
              </div>
              <div style={{ marginTop: 5, fontSize: 10, color: "rgba(255,255,255,.5)" }}>
                {queued ? "Your latest changes are queued — they apply right after this one."
                  : film ? "Keep editing if you like — the file swaps in when it’s ready (~1–2 min)."
                  : "Your current reel keeps playing — the new cut swaps in when it’s ready (~1–2 min)."}
              </div>
            </div>
          )}

          {/* transport — drives the mp4 or the live cut, whichever is on the canvas */}
          <div style={{ display: "flex", alignItems: "center", gap: 11, marginBottom: 10 }}>
            <div onClick={togglePlay} style={{ flex: "none", width: 34, height: 34, borderRadius: "50%", background: "rgba(255,255,255,.14)", backdropFilter: "blur(8px)", border: "1px solid rgba(255,255,255,.22)", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}>
              <span style={{ fontSize: 12, color: "#fff" }}>{playing ? "❚❚" : "▶"}</span>
            </div>
            <div onClick={scrub} style={{ flex: 1, height: 16, display: "flex", alignItems: "center", cursor: "pointer" }}>
              <div style={{ position: "relative", width: "100%", height: 3, borderRadius: 99, background: "rgba(255,255,255,.25)" }}>
                <div style={{ position: "absolute", left: 0, top: 0, height: "100%", borderRadius: 99, background: A, width: `${(playhead * 100).toFixed(1)}%` }} />
                <div style={{ position: "absolute", top: "50%", transform: "translate(-50%,-50%)", left: `${(playhead * 100).toFixed(1)}%`, width: 9, height: 9, borderRadius: "50%", background: "#fff" }} />
              </div>
            </div>
            <span style={{ flex: "none", fontFamily: "var(--mono)", fontSize: 10, color: "rgba(255,255,255,.6)" }}>{curTime}</span>
          </div>

          {/* one-time nudge: these are yours to change */}
          {hint && !tool && (
            <div onClick={() => setHint(false)} style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, margin: "0 4px 8px", padding: "7px 12px", borderRadius: 999, background: "rgba(92,230,192,.12)", border: "1px solid rgba(92,230,192,.32)", color: A, fontSize: 11.5, fontWeight: 600, animation: "tr-pulse 2s ease-in-out infinite", cursor: "pointer" }}>
              ✨ Make it yours — shots, highlight, zoom, music or the title
            </div>
          )}

          {/* the tools — the canvas's four plus 🔍 Zoom, which got its own tool so shot tiles stay at ✕ + ⇅ */}
          <div style={{ display: "flex", justifyContent: "space-between", gap: 6, padding: "0 6px", marginBottom: 10 }}>
            <div data-testid="tool-shots" onClick={() => { setHint(false); setTool(null); setShotsOpen(true); }} style={toolBtn(shotsOpen)}>
              <span style={toolIcon}>▦</span><span style={toolLabel}>Shots</span>
            </div>
            <div data-testid="tool-highlight" onClick={() => openTool("highlight")} style={toolBtn(tool === "highlight")}>
              <span style={toolIcon}>★</span><span style={toolLabel}>Highlight</span>
            </div>
            <div data-testid="tool-zoom" onClick={() => openTool("zoom")} style={toolBtn(tool === "zoom")}>
              <span style={toolIcon}>🔍</span><span style={toolLabel}>Zoom</span>
            </div>
            <div data-testid="tool-music" onClick={() => openTool("music")} style={toolBtn(tool === "music")}>
              <span style={toolIcon}>♪</span><span style={toolLabel}>Music</span>
            </div>
            <div data-testid="tool-title" onClick={() => openTool("title")} style={toolBtn(tool === "title")}>
              <span style={toolIcon}>✎</span><span style={toolLabel}>Title</span>
            </div>
          </div>
        </div>

        {/* action bar — UPDATE (apply, stay) · DONE (apply if needed, back to the reel) */}
        <div style={{ position: "relative", zIndex: 2, flex: "none", display: "flex", gap: 9, padding: "0 18px calc(14px + env(safe-area-inset-bottom))" }}>
          {(dirty || updating) && (
            <div data-testid="update-reel" onClick={canUpdate ? reroll : undefined} aria-disabled={!canUpdate}
              style={{ flex: 1, cursor: canUpdate ? "pointer" : "default", display: "flex", alignItems: "center", justifyContent: "center", gap: 7, fontWeight: 700, fontSize: 14, padding: 14, borderRadius: 13, whiteSpace: "nowrap", color: "#04221d", background: "linear-gradient(135deg,#5CE6C0,#56D6F5)", animation: canUpdate && !updating ? "tr-ring 1.4s ease-in-out infinite" : undefined, opacity: canUpdate ? 1 : 0.55 }}>
              {updateLabel}
            </div>
          )}
          <div data-testid="editor-done" onClick={() => { if (dirty) void reroll(); onExport(); }}
            style={dirty || updating
              ? { flex: "none", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 600, fontSize: 14, padding: "14px 22px", borderRadius: 13, whiteSpace: "nowrap", color: "#fff", background: "rgba(255,255,255,.1)", backdropFilter: "blur(10px)", border: "1px solid rgba(255,255,255,.18)" }
              : { flex: 1, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 7, fontWeight: 700, fontSize: 14, padding: 14, borderRadius: 13, whiteSpace: "nowrap", color: "#04221d", background: "linear-gradient(135deg,#5CE6C0,#56D6F5)" }}>
            {dirty && !updating ? "Done ✓" : "Done"}
          </div>
        </div>

        {zooming && (
          <ZoomFocusEditor
            src={zooming.preview_url || zooming.thumb_url || ""}
            fallbackSrc={zooming.thumb_url || undefined}
            initial={zoomFocus[zooming.mediaId] ?? null}
            onCancel={() => setZooming(null)}
            onDone={(f) => {
              const id = zooming.mediaId;
              setZoomFocus((z) => { const n = { ...z }; if (f) n[id] = f; else delete n[id]; return n; });
              setZooming(null);
            }}
          />
        )}

        {/* ── BOTTOM SHEET ─────────────────────────────────────────────────── */}
        {tool && (
          <>
            <div onClick={() => setTool(null)} style={{ position: "absolute", inset: 0, zIndex: 5, background: "rgba(0,0,0,.35)" }} />
            <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 6, background: "rgba(13,15,18,.97)", backdropFilter: "blur(20px)", borderRadius: "20px 20px 0 0", borderTop: "1px solid rgba(255,255,255,.1)", padding: "10px 18px calc(18px + env(safe-area-inset-bottom))", animation: "tr-up .22s ease" }}>
              <div style={{ width: 34, height: 4, borderRadius: 99, background: "rgba(255,255,255,.2)", margin: "0 auto 12px" }} />
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 13 }}>
                <span style={{ fontSize: 14.5, fontWeight: 700, color: "#fff" }}>{sheetTitle}</span>
                <span onClick={() => setTool(null)} style={{ width: 26, height: 26, borderRadius: "50%", background: "rgba(255,255,255,.08)", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: "rgba(255,255,255,.7)", fontSize: 12 }}>✕</span>
              </div>

              {/* MUSIC */}
              {tool === "music" && (
                <div>
                  <div style={{ display: "flex", gap: 2, background: "rgba(255,255,255,.07)", borderRadius: 11, padding: 2.5, marginBottom: 11 }}>
                    {MODES.map((m) => <div key={m.k} onClick={() => setVibe(m.k)} style={seg(vibe === m.k)}>{m.label}</div>)}
                  </div>
                  {vibe === "ai" && (
                    <div style={{ fontSize: 12, color: "rgba(255,255,255,.6)", lineHeight: 1.5, padding: "4px 2px 8px" }}>
                      We match a track to <b style={{ color: "#fff", fontWeight: 600 }}>where you went</b> — a Greek island gets tropical house, Brazil gets samba. Beat-synced automatically.
                    </div>
                  )}
                  {vibe === "track" && (
                    <div className="trs-scroll" style={{ maxHeight: 200, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
                      {!tracks.length && <div style={{ fontSize: 12, color: "rgba(255,255,255,.5)" }}>Loading tracks…</div>}
                      {tracks.map((t) => {
                        const on = trackId === t.id, playingT = previewId === t.id;
                        return (
                          <div key={t.id} onClick={() => setTrackId(t.id)} style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer", borderRadius: 11, padding: "10px 12px", transition: ".16s", ...(on ? { background: "rgba(92,230,192,.12)", border: "1px solid rgba(92,230,192,.4)", color: "#fff" } : { background: "rgba(255,255,255,.04)", border: "1px solid rgba(255,255,255,.07)", color: "rgba(255,255,255,.7)" }) }}>
                            <button onClick={(e) => { e.stopPropagation(); togglePreview(t.id); }} aria-label={playingT ? "Stop" : `Preview ${t.title}`} style={{ flex: "none", width: 30, height: 30, borderRadius: "50%", border: "none", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", background: playingT ? A : "rgba(255,255,255,.1)", color: playingT ? "#04221d" : "#fff", padding: 0 }}>
                              {/* real SVGs — the ▶/◼ text glyphs render BLANK on many Android fonts */}
                              {playingT
                                ? <svg width="10" height="10" viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8" rx="1.5" fill="currentColor" /></svg>
                                : <svg width="10" height="10" viewBox="0 0 10 10"><path d="M2.5 1.2v7.6L8.6 5z" fill="currentColor" /></svg>}
                            </button>
                            <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", color: on ? "#fff" : "rgba(255,255,255,.85)" }}>{t.title}</span>
                            <span style={{ flex: "none", fontFamily: "var(--mono)", fontSize: 9.5, opacity: 0.6, whiteSpace: "nowrap" }}>{t.style} · {t.bpm}</span>
                            {on && <span style={{ color: A, fontSize: 14, flex: "none" }}>✓</span>}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {vibe === "upload" && (
                    <div>
                      <label style={{ display: "flex", alignItems: "center", gap: 10, background: "rgba(255,255,255,.05)", border: "1px solid rgba(255,255,255,.1)", borderRadius: 11, padding: "12px 13px", cursor: uploadingMusic ? "default" : "pointer" }}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={A} strokeWidth="1.7"><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></svg>
                        <span style={{ fontSize: 12, color: uploadErr ? "#ff6b6b" : customMusic ? A : "#fff", flex: 1, fontFamily: "var(--mono)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{uploadingMusic ? "Uploading…" : uploadErr ? `Failed: ${uploadErr}` : customMusic ? "✓ Track ready — applies on the next update" : "Choose MP3…"}</span>
                        <span style={{ fontSize: 9.5, color: A, fontFamily: "var(--mono)", flex: "none" }}>{customMusic || ownUrl ? "change" : "browse"}</span>
                        <input type="file" accept="audio/*,.mp3" disabled={uploadingMusic} hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) onPickMusic(f); e.currentTarget.value = ""; }} />
                      </label>
                      {ownSrc && (
                        <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 8, background: "rgba(92,230,192,.12)", border: "1px solid rgba(92,230,192,.4)", borderRadius: 11, padding: "9px 12px" }}>
                          <button data-testid="own-track-listen" onClick={() => togglePreview(OWN)} aria-label={previewId === OWN ? "Stop" : "Listen to your track"} style={{ flex: "none", width: 30, height: 30, borderRadius: "50%", border: "none", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", background: previewId === OWN ? A : "rgba(255,255,255,.12)", color: previewId === OWN ? "#04221d" : "#fff", padding: 0 }}>
                            {previewId === OWN
                                ? <svg width="10" height="10" viewBox="0 0 10 10"><rect x="1" y="1" width="8" height="8" rx="1.5" fill="currentColor" /></svg>
                                : <svg width="10" height="10" viewBox="0 0 10 10"><path d="M2.5 1.2v7.6L8.6 5z" fill="currentColor" /></svg>}
                          </button>
                          <span style={{ fontSize: 12, color: "#fff" }}>{previewId === OWN ? "Playing — tap to stop" : "Listen to your track"}</span>
                        </div>
                      )}
                      {ownSrc && ownDur > 0 && (
                        <div data-testid="own-start" style={{ marginTop: 8, background: "rgba(255,255,255,.05)", border: "1px solid rgba(255,255,255,.1)", borderRadius: 11, padding: "10px 13px 8px" }}>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 4 }}>
                            <span style={{ fontSize: 12, color: "#fff", fontWeight: 600 }}>Start the song at</span>
                            <span data-testid="own-start-time" style={{ fontFamily: "var(--mono)", fontSize: 12, color: A }}>{mmss(musicStart ?? applied.musicStart ?? 0)}<span style={{ color: "rgba(255,255,255,.4)" }}> / {mmss(ownDur)}</span></span>
                          </div>
                          <input data-testid="own-start-slider" type="range" min={0} max={Math.max(0, Math.floor(ownDur - 5))} step={0.5} value={musicStart ?? applied.musicStart ?? 0}
                            onChange={(e) => { const t = Number(e.target.value); setMusicStart(t); const a = audioRef.current; if (a && previewId === OWN) a.currentTime = t; }}
                            style={{ width: "100%", accentColor: A }} />
                          <div style={{ fontSize: 10.5, color: "rgba(255,255,255,.45)", lineHeight: 1.4 }}>Slide to where the reel should open — the chorus usually works best. ▶ plays from there.</div>
                        </div>
                      )}
                      <div style={{ fontSize: 10.5, color: "rgba(255,255,255,.45)", marginTop: 8, lineHeight: 1.45 }}>Use a song you have the rights to — a chart track can get your reel muted when you post it.</div>
                    </div>
                  )}
                </div>
              )}

              {/* LENGTH */}
              {/* MOMENTS */}
              {/* HIGHLIGHT — the canvas gives the drop its own tool: a strip of the shots that are
                  actually in the reel, one of which gets the beat drop. */}
              {tool === "highlight" && (
                <div>
                  <div style={{ fontSize: 11.5, color: "rgba(255,255,255,.6)", lineHeight: 1.5, marginBottom: 11 }}>
                    Star the shots that matter most. Each holds longer and hits on a beat of the song — the first one gets the drop.
                  </div>
                  <div className="trs-scroll" style={{ display: "flex", gap: 7, overflowX: "auto", paddingBottom: 4 }}>
                    {reelOrder.map((g) => {
                      const on = stars.includes(g.mediaId);
                      return (
                        <div key={g.mediaId} data-testid="highlight-shot" data-media={g.mediaId} data-starred={on ? "1" : "0"}
                          onClick={() => setMoment(g.mediaId)}
                          style={{ position: "relative", flex: "none", width: 76, height: 112, borderRadius: 11, cursor: "pointer", transition: ".16s", overflow: "hidden", background: "#14161a", ...(on ? { boxShadow: "0 0 0 2px #fff" } : { opacity: 0.75 }) }}>
                          {g.thumb_url && <img src={g.thumb_url} alt="" loading="lazy" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />}
                          <span style={{ position: "absolute", top: 6, right: 6, width: 20, height: 20, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11,
                            ...(on ? { background: "#fff", color: "#0a0c0f" } : { background: "rgba(0,0,0,.45)", border: "1px solid rgba(255,255,255,.35)", color: "rgba(255,255,255,.6)" }) }}>★</span>
                        </div>
                      );
                    })}
                  </div>
                  <div data-testid="highlight-status" style={{ fontSize: 11.5, color: stars.length ? A : "rgba(255,255,255,.5)", marginTop: 10, fontWeight: stars.length ? 600 : 400 }}>
                    {stars.length
                      ? `${stars.length === 1 ? "Highlight" : "Highlights"}: shot${stars.length > 1 ? "s" : ""} ${reelOrder.map((g, i) => (stars.includes(g.mediaId) ? `#${i + 1}` : null)).filter(Boolean).join(", ")} — on the beat.`
                      : "No highlight yet — the reel still cuts on the beat; a star makes a shot hit on the drop."}
                  </div>
                </div>
              )}

              {/* ZOOM — its own tool, like Highlight: a strip of the shots in the reel; tap one to
                  pick the subject the render should crop in on (a surfer who's a dot on the water). */}
              {tool === "zoom" && (
                <div>
                  <div style={{ fontSize: 11.5, color: "rgba(255,255,255,.6)", lineHeight: 1.5, marginBottom: 11 }}>
                    Something too small in the frame? Tap a shot, then tap the subject — the reel crops in on it.
                  </div>
                  <div className="trs-scroll" style={{ display: "flex", gap: 7, overflowX: "auto", paddingBottom: 4 }}>
                    {reelOrder.map((g) => {
                      const on = !!zoomFocus[g.mediaId];
                      return (
                        <div key={g.mediaId} data-testid="zoom-shot" data-media={g.mediaId}
                          onClick={() => setZooming(g)}
                          style={{ position: "relative", flex: "none", width: 76, height: 112, borderRadius: 11, cursor: "pointer", transition: ".16s", overflow: "hidden", background: "#14161a", ...(on ? { boxShadow: `0 0 0 2px ${A}` } : {}) }}>
                          {g.thumb_url && <img src={g.thumb_url} alt="" loading="lazy" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />}
                          <span style={{ position: "absolute", top: 6, right: 6, width: 20, height: 20, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10,
                            ...(on ? { background: A, color: "#04221d" } : { background: "rgba(0,0,0,.45)", border: "1px solid rgba(255,255,255,.35)" }) }}>🔍</span>
                        </div>
                      );
                    })}
                  </div>
                  <div data-testid="zoom-status" style={{ fontSize: 11.5, color: Object.keys(zoomFocus).length ? A : "rgba(255,255,255,.5)", marginTop: 10, fontWeight: Object.keys(zoomFocus).length ? 600 : 400 }}>
                    {Object.keys(zoomFocus).length
                      ? `${Object.keys(zoomFocus).length} shot${Object.keys(zoomFocus).length > 1 ? "s" : ""} zoomed in.`
                      : "No zoom — every shot shows its full frame."}
                  </div>
                </div>
              )}

              {/* TITLE & OUTRO */}
              {tool === "title" && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 15 }}>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 600, color: "#fff", marginBottom: 3 }}>Opening title <span style={{ fontWeight: 400, color: "rgba(255,255,255,.4)" }}>over the first shot</span></div>
                        <div style={{ fontSize: 11, color: "rgba(255,255,255,.55)", marginBottom: 9 }}>Your place + date show automatically. Type to rename the trip — the date stays.</div>
                        <input value={openLine} onChange={(e) => setOpenLine(e.target.value.slice(0, 40))} placeholder="e.g. Paros — or “The Boys’ Trip”" maxLength={40} style={{ width: "100%", boxSizing: "border-box", background: "rgba(255,255,255,.05)", border: "1px solid rgba(255,255,255,.12)", borderRadius: 11, padding: "12px 13px", fontSize: 13, color: "#fff", outline: "none" }} />
                      </div>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 600, color: "#fff", marginBottom: 3 }}>Closing line <span style={{ fontWeight: 400, color: "rgba(255,255,255,.4)" }}>over the group ending</span></div>
                        <div style={{ fontSize: 11, color: "rgba(255,255,255,.55)", marginBottom: 9 }}>The last line of your movie. Leave empty to use the group’s own send-off from the chat.</div>
                        <input value={endLine} onChange={(e) => setEndLine(e.target.value.slice(0, 60))} placeholder="next year again 🥂" maxLength={60} style={{ width: "100%", boxSizing: "border-box", background: "rgba(255,255,255,.05)", border: "1px solid rgba(255,255,255,.12)", borderRadius: 11, padding: "12px 13px", fontSize: 13, color: "#fff", outline: "none" }} />
                      </div>
                    </div>
              )}

            </div>
          </>
        )}
      </div>
    </div>
  );
}
