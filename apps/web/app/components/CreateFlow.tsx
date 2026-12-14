"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { api, claimLastJob } from "@/lib/api";
import { clearJobProgress } from "@/lib/useJobProgress";
import { useUser } from "@/lib/useUser";
import { PREVIEW_READY, FILM_READY, type GridItem, type Job, type FilmData } from "@/lib/types";
import { EditorView } from "./EditorView";
import { ShotsPicker } from "./ShotsPicker";
import { MusicStep } from "./MusicStep";
import { ReelView } from "./ReelView";

// THREE PLACES, AND PROGRESS LIVES IN ALL OF THEM. The reel (watch, unlock, download), the editor
// (change the cut), and the two wizard steps that make the first one. There is no progress SCREEN:
// a reel being made is something happening TO the reel, so the wait is a card on the reel page —
// the user is never sent somewhere they then have to be brought back from.
// "export"/"editor"/"generating" are legacy ?s= values kept as aliases so old links, the purchase
// email and bookmarks still land somewhere sensible.
type Screen = "reel" | "edit" | "shots" | "music";
const SCREEN_ALIAS: Record<string, Screen> = { export: "reel", editor: "edit", generating: "reel" };
const asScreen = (v: string | null): Screen | null =>
  v ? ((SCREEN_ALIAS[v] ?? (["reel", "edit", "shots", "music"].includes(v) ? (v as Screen) : null))) : null;
type Music = "ai" | "upload";

// THE CANVAS FLOW. `ingested` no longer means "wait" — with SHOTS_FIRST the worker stops there
// having built the grid and thumbnails but spent nothing, so that state IS the shots picker.
// `planned` still means the expensive half is running, and anything renderable is the reel.
// `uploaded`/`ingested` = the wizard (the grid arrives seconds later; the picker waits for it in
// place rather than behind a loading page). Everything else is the reel — including `planned`,
// where the reel page IS the progress.
const screenForState = (s?: string): Screen =>
  s === "uploaded" || s === "ingested" ? "shots" : "reel";

// The settings a re-roll applies. Kept as one snapshot so "what's on the reel now" (applied)
// vs "what you've changed since" (current) survives refresh / Android tab discard — the dirty
// state, and therefore the Re-roll button, must never lie after a reload.
type Applied = { length: number; vibe: string; customMusic: string | null; trackId: string | null; endLine: string; openLine: string; musicStart: number | null };
/** "Create my reel" has been pressed for this job — survives the reload that a long plan invites. */
const createKey = (id?: string | null) => `tr-created-${id ?? "anon"}`;
const DEFAULT_APPLIED: Applied = { length: 30, vibe: "ai", customMusic: null, trackId: null, endLine: "", openLine: "", musicStart: null };
const EDIT_TTL_MS = 24 * 3600e3;

// Can the user WATCH this reel right now? True once a render exists — including while a re-roll
// re-cuts it (state goes back to `planned` but the previous mp4 still plays). Without this, a
// refresh or an Android tab-discard mid-re-roll threw the user out of the editor onto the
// progress screen, which is what "pressing re-roll took me out of the editor" was.
const watchable = (j: Job | null | undefined) =>
  !!j && (PREVIEW_READY.includes(j.state) || !!j.preview_url);

/** Everything an update can change — computed by the editor, applied by `reroll`. */
type RerollEdits = { exclude: string[]; pin: string[]; order?: string[]; highlights?: string[]; mode?: "director" | "story"; musicStartSec?: number; lengthSec?: number; vibe?: string; customMusic?: string; trackId?: string; feature?: string; openLine?: string; endLine?: string; closingOnly?: boolean; zoomFocus?: Record<string, { x: number; y: number }>; merge?: boolean };

export function CreateFlow() {
  const params = useSearchParams();
  const router = useRouter();
  const urlJob = params.get("job");
  const paid = params.get("paid") === "1";
  // BACK FROM THE PAYMENT PAGE. Gumroad's post-purchase redirect can't always carry the reel id,
  // so /create?paid=1 could land with no job — "where is the unlocked page?". Fall back to the
  // reel we remembered, which is the one they just paid for.
  const [resumedJob, setResumedJob] = useState<string | null>(null);
  useEffect(() => {
    if (urlJob || resumedJob) return;
    try {
      const raw = localStorage.getItem("tr-last-job");
      if (raw) setResumedJob(JSON.parse(raw).id ?? null);
    } catch { /* private mode */ }
  }, [urlJob, resumedJob]);
  const jobId = urlJob ?? resumedJob;
  // Arrived through Android's Share → TripsReel: the server made the reel, so this browser never
  // claimed it — without this it was missing from "Your reels" and the home chip.
  // Pasted group messages for a photos reel — kept on the phone until Create (see createReel).
  const [pasted, setPasted] = useState("");
  useEffect(() => { if (!urlJob) return; try { setPasted(localStorage.getItem(`tr-pasted-${urlJob}`) ?? ""); } catch { /* private mode */ } }, [urlJob]);
  const fromShare = params.get("from") === "share";
  useEffect(() => { if (fromShare && urlJob) claimLastJob(urlJob); }, [fromShare, urlJob]);
  const urlScreen = asScreen(params.get("s"));

  const [job, setJob] = useState<Job | null>(null);
  const [screen, setScreen] = useState<Screen | null>(null);
  // Soundtrack choice lives HERE (not in EditorView) so it survives the editor↔generating remount
  // across re-rolls — otherwise a length/grid re-roll would drop the user's chosen track.
  const [vibe, setVibe] = useState("ai");
  const [customMusic, setCustomMusic] = useState<string | null>(null);
  const [trackId, setTrackId] = useState<string | null>(null);   // an exact track picked in the editor
  const [length, setLength] = useState(30);
  const [endLine, setEndLine] = useState("");
  const [openLine, setOpenLine] = useState("");   // opener title override (empty = auto place)
  // Photos uploaded but not yet folded in. They wait for Re-roll, like every other edit —
  // so ONE regeneration applies photos + length + track + sign-off together.
  const [pendingPhotos, setPendingPhotos] = useState(0);
  const [quality, setQuality] = useState("1080");
  const [moments, setMoments] = useState(0);
  const [genFromEditor, setGenFromEditor] = useState(false);
  const [applied, setApplied] = useState<Applied>(DEFAULT_APPLIED);
  // The mp4 the editor plays — the ONLY preview engine (it's the one that plays flawlessly on
  // every phone). Set once on editor entry and bumped ONLY when a re-roll's fresh render lands,
  // so background job polling never reloads the <video> mid-watch.
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);   // a re-roll is re-rendering right now
  const updatingRef = useRef(false);                 // the same flag for the queue below — refs don't go stale in a 7-minute loop
  // ONE UPDATE AT A TIME, NONE LOST. The server refuses a re-cut while a render is running (409 —
  // a real user hit it 2026-10-31 17:35 by pressing again mid-render and got an error card).
  // Pressing Update during an update now parks the edits here; they run the moment this one lands.
  const queuedEdits = useRef<RerollEdits | null>(null);
  const [queued, setQueued] = useState(false);
  const [updatingLabel, setUpdatingLabel] = useState<string | null>(null);
  const [updatingError, setUpdatingError] = useState<string | null>(null);   // a re-roll the server refused
  // THE CUT, BEFORE THE MP4. select.ts writes the compiled film seconds after Create; the mp4 takes
  // ~real time. While there is no mp4 — or a re-roll has produced a newer cut than the mp4 playing —
  // the reel page (and the editor) play the film live through the same composition. `liveBase`
  // below remembers which cut the current mp4 came from, so a stale film never covers a fresh render.
  const [film, setFilm] = useState<FilmData | null>(null);
  // The cut the current mp4 was rendered from, pinned when a re-roll STARTS: the first film fetched
  // after `updating` flips is still the old one (the POST hasn't even been sent), so it is the
  // baseline, and anything with a newer version is the re-roll's cut. The old scheme compared
  // against a ref that was bumped by every fetched film — so it matched itself and the live cut
  // never showed during a re-roll; and it was null whenever the editor opened on an existing mp4
  // (nothing fetches the film while idle), which disabled live for that case too.
  const liveBase = useRef<number | null>(null);
  const liveBaseUnknown = useRef(false);
  useEffect(() => {
    if (!updating) return;
    liveBase.current = film?.plan_version ?? null;
    liveBaseUnknown.current = film == null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updating]);
  useEffect(() => {
    if (!jobId || !job || !FILM_READY.includes(job.state)) return;
    if (previewUrl && !updating && job.state !== "planned") return;
    let stop = false;
    const tick = async () => {
      try {
        const f = await api.getFilm(jobId);
        if (stop) return;
        if (liveBaseUnknown.current) { liveBase.current = f.plan_version; liveBaseUnknown.current = false; }
        setFilm((cur) => (cur && cur.plan_version === f.plan_version ? cur : f));
      } catch { /* not compiled yet — 409 until select.ts has run */ }
    };
    tick();
    const id = setInterval(tick, 3000);
    return () => { stop = true; clearInterval(id); };
  }, [jobId, job?.state, previewUrl, updating]);
  const showLive = !!film && (!previewUrl || (updating && film.plan_version !== liveBase.current));
  // The song's start point is part of the applied baseline, like the length.
  useEffect(() => {
    if (job?.music_start_sec == null || job.state === "uploaded" || job.state === "ingested") return;
    setApplied((a) => (a.musicStart === job.music_start_sec ? a : { ...a, musicStart: job.music_start_sec ?? null }));
  }, [job?.music_start_sec, job?.state]);
  // The canvas flow's first pass: the picks made BEFORE anything is generated.
  // DIRECTOR MODE: the reel is the ids in the order they were tapped — that list goes to the
  // engine verbatim (`order`, mode "director") and nothing re-sorts it. The stars are the
  // highlights: the first gets the drop, each lands on a musical accent.
  const [firstOrder, setFirstOrder] = useState<string[] | null>(null);
  const [firstStars, setFirstStars] = useState<string[]>([]);
  const [firstGrid, setFirstGrid] = useState<GridItem[]>([]);
  const [creating, setCreating] = useState(false);
  const [firstAdding, setFirstAdding] = useState(false);
  // Has the expensive half been asked for? Before it has, the wait is a few seconds of unzipping
  // and nothing is being generated — so it must not look like it is.
  const [created, setCreated] = useState(false);
  const ingestLastTry = useRef(0);
  const prevJob = useRef<Job | null>(null);  // the reel before a re-roll, to restore on cancel
  const hydrated = useRef(false);
  const lenAdopted = useRef(false);   // the job's length has been (or need not be) taken on
  const createIssued = useRef(false); // "Create my reel" pressed — the picker must not re-open
  const wanted = useRef<Screen | null>(null); // last programmatic nav, so the URL-sync effect ignores it
  const { user } = useUser();
  const claimed = useRef(false);

  // Navigate between screens THROUGH the URL (?s=…) so the phone's back gesture moves between
  // export ↔ editor instead of dumping the user out of the flow, and a refresh/deep-link lands
  // back on the same screen. Only editor→export pushes a history entry; everything else replaces
  // (nobody wants to "go back" to a progress screen).
  const go = (s: Screen, mode: "push" | "replace" = "replace") => {
    wanted.current = s;
    setScreen(s);
    const q = new URLSearchParams(Array.from(params.entries()));
    q.set("s", s);
    router[mode](`/create?${q.toString()}`, { scroll: false });
  };

  // Every pending edit — length, track, closing line, photos-awaiting-reroll — survives a reload
  // or Android tab discard, so the user can ALWAYS get back to their last edit. `cur` is what
  // they've set, `applied` is what the current reel was actually generated with.
  useEffect(() => {
    if (!jobId || hydrated.current) return;
    hydrated.current = true;
    // A reload mid-plan is still "creating" — the progress screen, not the pre-wizard loader.
    try {
      if (localStorage.getItem(createKey(jobId))) { createIssued.current = true; setCreated(true); }
    } catch { /* private mode */ }
    try {
      const raw = localStorage.getItem(`tr-edit-${jobId}`);
      if (!raw) return;
      const e = JSON.parse(raw);
      if (Date.now() - (e.t ?? 0) > EDIT_TTL_MS) { localStorage.removeItem(`tr-edit-${jobId}`); return; }
      const c = e.cur ?? {};
      if (c.length) { setLength(c.length); lenAdopted.current = true; }
      if (c.vibe) setVibe(c.vibe);
      if (c.customMusic !== undefined) setCustomMusic(c.customMusic);
      if (c.trackId !== undefined) setTrackId(c.trackId);
      if (c.endLine !== undefined) setEndLine(c.endLine);
      if (c.openLine !== undefined) setOpenLine(c.openLine);
      if (e.quality) setQuality(e.quality);
      if (e.pendingPhotos) setPendingPhotos(e.pendingPhotos);
      if (e.rerolling) setGenFromEditor(true);
      if (e.applied) setApplied({ ...DEFAULT_APPLIED, ...e.applied });
    } catch { /* private mode */ }
  }, [jobId]);
  useEffect(() => {
    if (!jobId || !hydrated.current) return;
    try {
      localStorage.setItem(`tr-edit-${jobId}`, JSON.stringify({
        t: Date.now(),
        cur: { length, vibe, customMusic, trackId, endLine, openLine },
        applied, quality, pendingPhotos, rerolling: genFromEditor,
      }));
    } catch { /* private mode */ }
  }, [jobId, length, vibe, customMusic, trackId, endLine, openLine, quality, pendingPhotos, genFromEditor, applied]);

  // Adopt the preview mp4 once (per editor entry) — NOT on every poll, or the re-signed URL
  // would reload the <video> and snap it to 0.
  useEffect(() => {
    if (!previewUrl && !updating && job?.preview_url) setPreviewUrl(job.preview_url);
  }, [job?.preview_url, previewUrl, updating]);

  // Reloaded WHILE a re-roll was running (mobile tab discard, manual refresh): pick the job back
  // up — show the progress bar again and swap the video when the fresh render lands.
  useEffect(() => {
    if (!jobId || !job || updating) return;
    if (job.state !== "planned" || !job.preview_url) return;
    setUpdating(true); updatingRef.current = true;
    let stop = false;
    (async () => {
      for (let i = 0; i < 150 && !stop; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        try {
          const j = await api.getJob(jobId);
          if (PREVIEW_READY.includes(j.state) && j.preview_url) { setJob(j); setPreviewUrl(j.preview_url); break; }
        } catch { /* transient */ }
      }
      if (!stop) { setUpdating(false); updatingRef.current = false; }
    })();
    return () => { stop = true; };
  }, [jobId, job?.state, screen, updating]);

  // Back/forward pressed: adopt the screen from the URL — guarded, so a deep-link to the editor
  // while the reel is still cooking shows the progress screen instead of a broken editor.
  useEffect(() => {
    if (!urlScreen || screen === null) return;
    if (urlScreen === screen) { if (wanted.current === screen) wanted.current = null; return; }
    if (wanted.current) return;  // our own router.push/replace still settling — not a back press
    const ready = job ? watchable(job) : false;
    setScreen(ready ? urlScreen : screenForState(job?.state));
  }, [urlScreen, screen, job]);

  // If the user is (or becomes) signed in, tie this reel to them so it's saved + recoverable.
  useEffect(() => {
    if (user && jobId && !claimed.current) { claimed.current = true; api.claimJob(jobId).catch(() => {}); }
  }, [user, jobId]);

  // Remember the most recent reel, so the home page can offer the way BACK ("Continue your
  // reel") — without this, leaving the editor for the landing was a one-way door for anyone
  // not signed in. A failed job clears it (nothing to come back to).
  useEffect(() => {
    if (!jobId) return;
    // Only a VISIBLE page may claim it. Android restoring a background tab that still points at an
    // older reel would otherwise silently steal the pointer from the reel you're actually making.
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    try {
      if (job?.state === "failed") localStorage.removeItem("tr-last-job");
      else localStorage.setItem("tr-last-job", JSON.stringify({ id: jobId, t: Date.now() }));
    } catch { /* private mode */ }
  }, [jobId, job?.state]);

  // Poll the job only while something is changing — the first cut, or post-pay (→ rendered). In
  // the editor we STOP, so the preview URL stays stable (re-signing it each tick would reload the
  // <video> and snap it to 0).
  useEffect(() => {
    if (!jobId) return;
    let stop = false;
    const tick = async () => { try { const j = await api.getJob(jobId); if (!stop) setJob(j); } catch { /* keep polling */ } };
    tick();
    const working = screen === null || (paid && job?.state !== "rendered")
      // The wizard is waiting for the grid, or the reel page is showing the first cut being made.
      || ((screen === "shots" || screen === "music") && job?.state === "uploaded")
      // After an in-place re-roll the mp4 re-renders in the background — keep polling on the reel
      // screen so the fresh cut (and the download) appear the moment they land.
      || (screen === "reel" && job?.state === "planned")
      // THE REEL PAGE WITH NOTHING TO WATCH IS A WAIT — poll until there is a film. The one poll that
      // fired as the screen switched to "reel" raced the POST /create (the chat PUT ahead of it made
      // the order certain on a phone) and came back `ingested`; with `planned` the only condition
      // above, nothing ever asked again, and a user sat on "Rendering your reel · 99%" for three
      // minutes over a reel that had been ready since the first (2026-10-31).
      || (screen === "reel" && job?.state !== "failed" && !watchable(job))
      || (created && job?.state !== "failed" && !PREVIEW_READY.includes(job?.state ?? "uploaded"));
    if (!working) return () => { stop = true; };
    const id = setInterval(tick, 2500);
    return () => { stop = true; clearInterval(id); };
  }, [jobId, screen, paid, created, job?.state, job?.preview_url]);

  // Derive the initial screen — the URL's ?s= wins when the reel is ready for it (that's the
  // "navigate back to your last edit" restore), else fall back to job state. Routed through go()
  // so the base history entry always carries ?s= for the back/forward sync above.
  useEffect(() => {
    if (screen || !job) return;
    const ready = watchable(job);
    // ?paid=1 (the post-checkout return, the email link) lands on the REEL — that's where the
    // download now lives; there is no separate export page any more.
    const want: Screen = paid ? "reel"
      : urlScreen && ready ? urlScreen
      : screenForState(job.state);
    go(want);
  }, [job, screen, paid]);

  // A job that has been ASKED to create must never be shown the picker again. `POST /create`
  // flips the state to `planned` immediately, so this is only about the seconds around the tap —
  // and about a reload during them, which is why the marker is persisted.
  useEffect(() => {
    if (screen !== "shots" && screen !== "music") return;
    if (!created && !createIssued.current) return;
    if (job?.state === "uploaded" || job?.state === "ingested") go("reel", "replace");
  }, [screen, created, job?.state]);

  // The reel has landed. If the user stepped away during the wait (locked the phone, switched
  // apps), ping them: a real notification where it's granted, and a flashing tab title + vibration
  // everywhere else (covers iOS Safari, which has no Notification API).
  useEffect(() => {
    if (created && job && PREVIEW_READY.includes(job.state)) {
      if (typeof document !== "undefined" && document.hidden) {
        if ("Notification" in window && Notification.permission === "granted") {
          const opts = { body: "Tap to watch and edit it.", icon: "/icon-192.png", tag: "tr-ready", data: { url: `/create?job=${jobId}` } };
          // Android Chrome only supports notifications through the service worker — the page-level
          // constructor THROWS there (which is why "notify me" never fired on Android). Try the SW
          // route first; fall back to the constructor for desktop browsers without the SW ready.
          navigator.serviceWorker?.getRegistration("/sw.js")
            .then((reg) => { if (reg) return reg.showNotification("Your reel is ready 🎬", opts); throw new Error("no sw"); })
            .catch(() => { try { new Notification("Your reel is ready 🎬", opts); } catch { /* iOS Safari */ } });
        }
        try { navigator.vibrate?.(200); } catch { /* not on iOS */ }
        document.title = "✅ Your reel is ready!";
      }
      clearJobProgress(jobId);
      try { localStorage.removeItem(createKey(jobId)); } catch { /* private mode */ }
      setCreated(false);
      setGenFromEditor(false);  // the re-roll landed — clear the persisted "mid-reroll" flag too
      go("reel");
    }
  }, [created, job]);

  // Restore the tab title once the user comes back (clears the "✅ Ready" ping).
  useEffect(() => {
    const onVis = () => { if (typeof document !== "undefined" && !document.hidden) document.title = "TripsReel"; };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  // No music step: kick off generation as soon as we have the freshly-uploaded job. RETRIES
  // while the job stays `uploaded` (every poll, throttled to 20s): the single fire-and-forget
  // call stranded a real reel forever when it hit an API restart — the progress screen then
  // counted up to 53 minutes over a job nothing was processing.
  useEffect(() => {
    if (!jobId || job?.state !== "uploaded") return;
    if (Date.now() - ingestLastTry.current < 20_000) return;
    ingestLastTry.current = Date.now();
    api.startIngest(jobId).catch(() => { /* next poll retries */ });
  }, [jobId, job]);

  // The price the payment page will actually charge, fetched from the API. Hardcoding it here is
  // how the app came to advertise ₪34 while Gumroad charged a different amount in USD.
  const [priceLabel, setPriceLabel] = useState("$9");
  useEffect(() => { api.config().then((c) => c.price_label && setPriceLabel(c.price_label)).catch(() => {}); }, []);
  const summary = [
    { k: "Trip", v: "Your trip" },
    { k: "Length", v: `${length} seconds` },
    { k: "Quality", v: quality === "4K" ? "4K Ultra HD" : `${quality}p` },
    { k: "Soundtrack", v: vibe === "upload" ? "Your track" : vibe === "track" ? "Your pick" : "AI selection" },
    { k: "Moments", v: `${moments} clips` },
  ];

  // Add camera-roll photos to the current reel: upload them, then re-cut (merge) — folding the
  // new shots into the timeline. Same generating→editor handoff as a re-roll.
  async function addPhotos(files: File[], onProgress?: (done: number, total: number) => void) {
    if (!jobId || !files.length) return;
    const names = files.map((f) => f.name);
    const { uploads } = await api.addMedia(jobId, names);
    // Parallel + timed + resilient — see api.putAllToS3. A sequential, untimed loop is what left a
    // real upload hung forever on one stalled file out of 48 (no timeout on fetch, one file at a
    // time, one stall blocks everything after it with no way for the user to know).
    onProgress?.(0, uploads.length);
    const { succeeded, failed } = await api.putAllToS3(
      uploads, (name) => files.find((x) => x.name === name),
      { concurrency: 4, onProgress },
    );
    if (failed.length) console.warn(`${failed.length}/${uploads.length} photos failed to upload`, failed);
    if (!succeeded.length) throw new Error("None of those photos made it — check your connection and try again");
    // Only the browser knows the bytes have landed, so it's the browser that starts the placement
    // pass. Fire-and-forget: a failure just means the photos keep the old end-of-trip default.
    api.placeStaged(jobId).catch(() => {});
    // Do NOT re-cut yet — the photos sit in the pool and the editor goes "dirty". Re-roll folds
    // them in along with whatever else the user changed, so they only wait through one render.
    setPendingPhotos((n) => n + files.length);
  }

  // ADD PHOTOS BEFORE THE FIRST CUT. In the editor, added photos wait for a re-roll; here there
  // is nothing to re-roll yet, so the free prepare pass runs again and the new shots simply appear
  // in the grid — EXIF-placed by ingest, and pre-picked because the user asked for them.
  async function addFirstPhotos(files: File[]) {
    if (!jobId || !files.length || firstAdding) return;
    setFirstAdding(true);
    const names = new Set(files.map((f) => f.name));
    try {
      await addPhotos(files);
      // WAIT FOR MERGED, NOT FOR LONGER. The grid APPENDS staged uploads the instant they are
      // registered, so "the grid grew" is true within a second — while the photos are still
      // `staged:<file>` placeholders with no media id. Exiting there left the picker holding
      // placeholders and the Create button blocked for ever. The real signal is the added files
      // coming back as ordinary shots: present, and no longer staged.
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const g = await api.getGrid(jobId).catch(() => null);
        if (!g) continue;
        setFirstGrid(g);
        const merged = [...names].every((n) => g.some((x) => x.file === n && !x.staged));
        if (!merged) continue;
        // The user's own order survives — the newly added shots join at the end.
        setFirstOrder((prev) => {
          const n = [...(prev ?? [])];
          for (const it of g) if (it.mine && it.included && !n.includes(it.mediaId)) n.push(it.mediaId);
          return n;
        });
        break;
      }
    } finally { setFirstAdding(false); }
  }

  // The candidate grid, the moment the job reaches `ingested`. This is what makes the picker feel
  // instant: it exists after ~2s of ingest, with no model having run.
  useEffect(() => {
    if (!jobId || job?.state !== "ingested" || firstGrid.length) return;
    let alive = true;
    // Retry rather than give up: this is the only fetch standing between the user and the picker,
    // so a single blip used to leave them staring at a spinner with nothing else on its way.
    const load = (tries = 0) => api.getGrid(jobId).then((g) => {
      if (!alive) return;
      setFirstGrid(g);
      setFirstOrder(g.filter((x) => x.included).map((x) => x.mediaId));
    }).catch(() => { if (alive && tries < 8) setTimeout(() => load(tries + 1), 2000); });
    load();
    return () => { alive = false; };
  }, [jobId, job?.state, firstGrid.length]);

  // …and a net under it. The loop above lives inside one function call; this effect does not, so
  // a reload, a tab discard, or a poll that gave up can't leave the picker holding placeholders.
  useEffect(() => {
    if (!jobId || job?.state !== "ingested") return;
    if (!firstGrid.some((g) => g.staged)) return;
    const id = setInterval(() => {
      api.getGrid(jobId).then((g) => setFirstGrid(g)).catch(() => {});
    }, 3000);
    return () => clearInterval(id);
  }, [jobId, job?.state, firstGrid]);

  // PHOTOS STILL MERGING. A tile the server calls `staged` has no real media id yet — ingest is
  // still folding it into the trip. Creating a reel in that window is what put 21 shots with no
  // media into one user's film and killed the render, so the last step waits for it. Seconds, and
  // the grid poll in addFirstPhotos ends it.
  const staleMerge = useRef<number | null>(null);
  const stagedNow = firstGrid.some((g) => g.staged);
  if (stagedNow && staleMerge.current == null) staleMerge.current = Date.now();
  if (!stagedNow) staleMerge.current = null;
  // A DEADLINE, because a blocked button with no way out is worse than the race it prevents. If a
  // merge is still unfinished after two minutes something upstream has failed, and creating is
  // safe anyway now: the API strips unknown ids, select.ts ignores pins that name nothing, and the
  // renderer drops a shot it can't resolve. The block is an optimisation, not the only defence.
  const mergeStuck = staleMerge.current != null && Date.now() - staleMerge.current > 120_000;
  const mergingPhotos = (firstAdding || stagedNow) && !mergeStuck;

  // The reel's length comes from the JOB whenever this browser has nothing newer. `length` starts
  // at a 30 default, and the local edit state expires after a day (or never existed, on a second
  // device) — the editor then showed 30s for a 90s reel, and the next re-roll (a music change)
  // SENT that 30 and quietly saved it over the user's 90. Adopted in every state; once a reel
  // exists it is also the baseline, so adopting it isn't mistaken for an unapplied edit.
  useEffect(() => {
    if (lenAdopted.current || !job?.length_sec) return;
    lenAdopted.current = true;
    setLength(job.length_sec);
    if (job.state !== "uploaded" && job.state !== "ingested") {
      const len = job.length_sec;
      setApplied((a) => ({ ...a, length: len }));
    }
  }, [job?.length_sec, job?.state]);

  // "Create my reel" — the only button in the flow that spends anything.
  async function createReel(choice: { vibe?: string; trackId?: string; customMusic?: string; musicStartSec?: number }) {
    if (!jobId || creating || mergingPhotos) return;   // never cut around ids that don't exist yet
    setCreating(true);
    try {
      createIssued.current = true;
      setCreated(true);
      clearJobProgress(jobId);   // the picker's wait ended at 100% — this one starts at zero
      try { localStorage.setItem(createKey(jobId), "1"); } catch { /* private mode */ }
      // NEVER PIN A PLACEHOLDER. A photo added in the picker is `staged:<filename>` until ingest
      // merges it into the timeline and gives it a real id — pinning that placeholder put 21
      // phantom shots into one user's film, with no media behind them, and the render died on it
      // ("unexpected error" after a two-minute wait). Their photos still make the reel: ingest
      // merges the files and the planner prioritises anything the user uploaded.
      const staged = new Set(firstGrid.filter((g) => g.staged).map((g) => g.mediaId));
      const order = (firstOrder ?? []).filter((id) => !staged.has(id) && !id.startsWith("staged:"));
      const highlights = order.filter((id) => firstStars.includes(id));
      // The pasted messages go up NOW (not while typing): the plan reads them at Create, and
      // nothing the user pasted leaves the phone until they commit to it.
      if (!job?.has_chat) await api.setChat(jobId, pasted);
      const started = await api.createReel(jobId, {
        // DIRECTOR MODE: the tapped order IS the reel; the stars are the highlights.
        mode: "director", exclude: [], pin: order, order, highlights, feature: highlights[0],
        length_sec: length, music_start_sec: choice.musicStartSec,
        // snake_case — the API ignores unknown keys, so a spread `trackId` was silently dropped
        // and a track picked here never reached the reel.
        vibe: choice.vibe, track_id: choice.trackId, custom_music: choice.customMusic,
      });
      // The response IS the job, already `planned` — adopt it, so the page knows the wait has
      // started without depending on a poll that may have answered before the create landed.
      setJob((cur) => (cur && cur.id === started.id && PREVIEW_READY.includes(cur.state) ? cur : started));
      setVibe(choice.vibe ?? "ai"); setCustomMusic(choice.customMusic ?? null); setTrackId(choice.trackId ?? null);
      setApplied({ length, vibe: choice.vibe ?? "ai", customMusic: choice.customMusic ?? null, trackId: choice.trackId ?? null, endLine: "", openLine: "", musicStart: choice.musicStartSec ?? null });
      go("reel", "replace");
    } catch (e) {
      setUpdatingError(e instanceof Error && e.message ? e.message : "Couldn't start your reel — please try again.");
    }
    setCreating(false);
  }

  async function reroll(edits: RerollEdits) {
    if (!jobId) return;
    if (updatingRef.current) { queuedEdits.current = edits; setQueued(true); return; }
    claimLastJob(jobId);   // the reel you just edited IS your latest — front of the library + the home chip
    const body = {
      exclude: edits.exclude, pin: edits.pin, order: edits.order, highlights: edits.highlights, mode: edits.mode,
      music_start_sec: edits.musicStartSec, length_sec: edits.lengthSec, vibe: edits.vibe,
      custom_music: edits.customMusic, track_id: edits.trackId, feature: edits.feature, open_title: edits.openLine, end_line: edits.endLine ?? "",
      zoom_focus: edits.zoomFocus,
    };
    // ALWAYS IN PLACE. Adding photos rebuilds the whole timeline (merge → re-plan, a few minutes)
    // and used to bounce to the progress screen — but the PREVIOUS render is still playing
    // perfectly the whole time, so there is no reason to leave the editor for any re-roll. The
    // progress card covers every case now; the full-screen progress screen is only for a reel
    // that has never been generated.
    const merging = pendingPhotos > 0 || !!edits.merge;   // staged photos seen in the grid count too (another device may have added them)
    setUpdatingLabel(merging ? "Adding your photos" : null);
    setUpdatingError(null);
    setUpdating(true); updatingRef.current = true;
    try {
      const updated = merging
        ? await api.mergeMedia(jobId, body)
        : edits.closingOnly
        ? await api.setClosing(jobId, edits.endLine ?? "")
        : await api.select(jobId, body);
      if (merging) setPendingPhotos(0);
      // These settings are now ON the reel: they become the applied baseline (so the editor reads
      // clean), and the persisted tile edits are cleared (the refreshed grid reflects them).
      setApplied((a) => ({ length, vibe, customMusic, trackId, endLine: edits.endLine ?? "", openLine, musicStart: edits.musicStartSec ?? a.musicStart }));
      try { localStorage.removeItem(`tr-sel-${jobId}`); } catch { /* private mode */ }
      setJob(updated);
      // Phase 1: the job leaves `previewed` (select/render enqueued). Phase 2: it comes back.
      let left = false;
      for (let i = 0; i < 150; i++) {                      // up to ~7.5 min at 3s
        await new Promise((r) => setTimeout(r, 3000));
        try {
          const j = await api.getJob(jobId);
          if (!left) { if (!PREVIEW_READY.includes(j.state) || i >= 6) left = true; continue; }
          if (PREVIEW_READY.includes(j.state) && j.preview_url) {
            setJob(j);
            setPreviewUrl(j.preview_url);                  // the fresh render — swap the <video>
            break;
          }
        } catch { /* transient */ }
      }
    } catch (e) {
      // NEVER fail silently here. This used to be an empty catch: the server refused the re-cut
      // (409) and the progress card simply vanished, which reads as the app breaking for no reason.
      setUpdatingError(e instanceof Error && e.message ? e.message : "That edit didn’t go through — please try again.");
    }
    setUpdating(false); updatingRef.current = false;
    setUpdatingLabel(null);
    const next = queuedEdits.current;
    if (next) { queuedEdits.current = null; setQueued(false); void reroll(next); }
  }

  // EVERY HOOK ABOVE, EVERY EARLY RETURN BELOW. These two returns used to sit in the middle of the
  // hook list, so a render that took one ran fewer hooks than the render before it — React's
  // "Rendered fewer hooks than expected" (#300), which blanked the page right after Create when a
  // router transition briefly left `jobId` null. The rule is absolute: no hook after a return.
  if (!jobId) return <div style={{ maxWidth: 560, margin: "60px auto", textAlign: "center" }}><p className="muted">No film in progress. <a href="/">Start one →</a></p></div>;

  // A failed reel can't be refined — don't drop the user into a broken editor. Show the specific
  // reason when we have a friendly one (e.g. a chat exported with no media).
  if (job?.state === "failed") {
    const noMedia = (job.error || "").startsWith("NO_MEDIA");
    const msg = noMedia
      ? job.error!.replace(/^NO_MEDIA:\s*/, "")
      : "Something went wrong while building it. Starting a fresh one usually fixes it.";
    return (
      <div style={{ maxWidth: 520, margin: "80px auto", textAlign: "center", padding: "0 20px" }}>
        <div style={{ fontSize: 34, marginBottom: 12 }}>{noMedia ? "🖼️" : "⚠️"}</div>
        <h2 style={{ fontSize: 24, marginBottom: 10 }}>{noMedia ? "No photos or videos to use" : "This reel hit a snag"}</h2>
        <p className="muted" style={{ marginBottom: 22, lineHeight: 1.5 }}>{msg}</p>
        <a href="/" style={{ display: "inline-block", background: "var(--teal)", color: "#04221d", fontWeight: 700, padding: "11px 22px", borderRadius: 10, textDecoration: "none" }}>↻ Start a new reel</a>
      </div>
    );
  }


  return (
    <>
      {/* Nothing is known until the job loads — show a quiet splash, NOT the progress screen. It
          used to render the progress screen while `screen` was still null, so opening a FINISHED reel
          flashed "making your reel…" for a second before landing on the editor or the download.
          A one-second lie about what the app is doing reads as a broken app. */}
      {screen === null && (
        <div style={{ position: "fixed", inset: 0, zIndex: 60, background: "#07080a", display: "flex", alignItems: "center", justifyContent: "center" }}>
          <span style={{ width: 22, height: 22, border: "2px solid rgba(255,255,255,.14)", borderTopColor: "#5CE6C0", borderRadius: "50%", animation: "tr-spin .8s linear infinite" }} />
        </div>
      )}
      {/* THE REEL — watch it, unlock it, share it, or step into the editor. */}
      {screen === "reel" && (
        <ReelView
          jobId={jobId} job={job} previewUrl={previewUrl} priceLabel={priceLabel}
          film={showLive ? film : null}
          quality={quality} setQuality={setQuality}
          updating={updating} updatingLabel={updatingLabel} queued={queued}
          updatingError={updatingError} onDismissError={() => setUpdatingError(null)}
          onEdit={() => go("edit", "push")}
          onReels={() => router.push("/reels")}
          // THE FIRST CUT HAS NO FILM YET, so this page is the wait: the shots it was given,
          // playing behind the real worker progress.
          preparing={!previewUrl && !watchable(job)}
          previewThumbs={(firstOrder
            ? firstOrder.map((id) => firstGrid.find((g) => g.mediaId === id)).filter((g): g is GridItem => !!g)
            : firstGrid.filter((g) => g.included))
            .map((g) => g.thumb_url)
            .filter((u): u is string => !!u)
            .slice(0, 14)}
        />
      )}
      {/* S3 shots — the canvas's picker, and the FIRST thing after an upload: it opens straight
          away and its tiles arrive a few seconds later, instead of a progress page standing in
          front of it. */}
      {screen === "shots" && (
        <div style={{ position: "fixed", inset: 0, zIndex: 60, background: "#07080a", display: "flex", justifyContent: "center" }}>
          <div style={{ position: "relative", width: "100%", maxWidth: 480, height: "100dvh" }}>
            <ShotsPicker
              loading={!firstOrder}
              grid={firstGrid} order={firstOrder ?? []} stars={firstStars}
              cap={length >= 90 ? 36 : length >= 60 ? 24 : 12}
              isChat={!!job?.has_chat} adding={firstAdding}
              backLabel="Cancel" doneLabel="Next: soundtrack →"
              onBack={() => router.push("/")}
              onDone={() => go("music", "push")}
              onAddPhotos={addFirstPhotos}
              onOrder={setFirstOrder}
              onStars={setFirstStars}
            />
          </div>
        </div>
      )}

      {/* S2b music — then the only expensive button in the flow. */}
      {screen === "music" && (
        <MusicStep jobId={jobId}
          messages={job?.has_chat ? undefined : pasted}
          onMessages={job?.has_chat ? undefined : (t) => { setPasted(t); try { localStorage.setItem(`tr-pasted-${jobId}`, t); } catch { /* private mode */ } }}
          shots={firstOrder?.length ?? 0} lengthSec={length} busy={creating}
          blocked={mergingPhotos ? "Adding your photos to the trip…" : null}
          onBack={() => go("shots", "replace")} onCreate={createReel} />
      )}

      {screen === "edit" && (
        <EditorView
          jobId={jobId} job={job} previewUrl={previewUrl} film={showLive ? film : null} updating={updating} updatingLabel={updatingLabel} queued={queued}
          updatingError={updatingError} onDismissError={() => setUpdatingError(null)}
          length={length} setLength={setLength} quality={quality} setQuality={setQuality}
          vibe={vibe} setVibe={setVibe} customMusic={customMusic} setCustomMusic={setCustomMusic}
          trackId={trackId} setTrackId={setTrackId}
          endLine={endLine} setEndLine={setEndLine} openLine={openLine} setOpenLine={setOpenLine} pendingPhotos={pendingPhotos}
          applied={applied}
          priceLabel={priceLabel} onExport={() => go("reel")} onReroll={reroll}
          onMoments={setMoments} onAddPhotos={addPhotos}
          onUnstaged={() => setPendingPhotos((n) => Math.max(0, n - 1))}
        />
      )}
    </>
  );
}
