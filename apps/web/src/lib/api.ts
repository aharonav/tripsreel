// Typed REST client for the TripReel backend. All calls go through `request()` so error
// handling + base URL are uniform. The actual S3 PUT (upload) is a direct fetch to the
// presigned URL, not through our API.
import type {
  Job, CreateUploadResponse, AddMediaResponse, ClipSummary, Template, Length,
  GridItem, SelectionEdits, User, Project, Stats, Progress, Track,
} from "./types";

// Relative base by default: calls go to /api/* on this same origin, which Next proxies to
// the backend (see next.config.js). Avoids a second forwarded port + CORS in dev.
const BASE = process.env.NEXT_PUBLIC_API_BASE ?? "/api";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    // Surface the SERVER'S sentence when it wrote one. FastAPI puts it in `detail`, and those are
    // written for the user ("Your HD file is rendering right now — try again in a minute."); the
    // raw `API /jobs/x/merge failed: 409 {"detail":...}` form is only useful to us.
    const body = await res.text().catch(() => "");
    let detail = "";
    try { detail = JSON.parse(body)?.detail ?? ""; } catch { /* not JSON */ }
    throw new Error(detail || `API ${path} failed: ${res.status} ${body}`);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

// PUT one multipart chunk to its presigned URL; resolves with the part's ETag (needed to complete).
function putPart(url: string, blob: Blob, onProgress: (loaded: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        const etag = xhr.getResponseHeader("ETag") || xhr.getResponseHeader("etag") || "";
        etag ? resolve(etag) : reject(new Error("no ETag returned for part"));
      } else reject(new Error(`part failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("part interrupted"));
    xhr.send(blob);
  });
}

export const api = {
  createUpload: (lengthSec = 30) => request<CreateUploadResponse>(`/uploads?length_sec=${lengthSec}`, { method: "POST" }),

  // Chunked, resumable upload of a large .zip straight to storage (S3 multipart). Retries each part
  // on a drop, so a big group export survives a flaky connection. Returns the new job id.
  startMultipart: (parts: number, lengthSec = 30) =>
    request<{ job_id: string; upload_id: string; part_urls: string[] }>(`/uploads/multipart/start?length_sec=${lengthSec}`, { method: "POST", body: JSON.stringify({ parts }) }),
  completeMultipart: (body: { job_id: string; upload_id: string; parts: { PartNumber: number; ETag: string }[] }) =>
    request<{ ok: boolean }>(`/uploads/multipart/complete`, { method: "POST", body: JSON.stringify(body) }),
  uploadZipMultipart: async (file: Blob, onProgress: (pct: number) => void, lengthSec = 30): Promise<string> => {
    const CHUNK = 16 * 1024 * 1024;
    const partCount = Math.max(1, Math.ceil(file.size / CHUNK));
    const { job_id, upload_id, part_urls } = await api.startMultipart(partCount, lengthSec);
    claimLastJob(job_id);   // claim NOW — a stalled upload must not leave the old reel as "yours"
    const parts: { PartNumber: number; ETag: string }[] = new Array(partCount);
    // Upload parts CONCURRENTLY. Serially, a 130MB WhatsApp export is ~9 chunks one after another —
    // minutes on a phone, with nothing to distinguish "slow" from "stuck" (and if it never finishes,
    // the job row is stranded with no object in R2). Four in flight saturates the uplink instead.
    const loaded = new Array(partCount).fill(0);
    const report = () => {
      const sum = loaded.reduce((a: number, b: number) => a + b, 0);
      onProgress(Math.min(99, Math.round((sum / file.size) * 100)));
    };
    let next = 0;
    const worker = async () => {
      while (next < partCount) {
        const i = next++;
        const blob = file.slice(i * CHUNK, Math.min((i + 1) * CHUNK, file.size));
        for (let attempt = 0; ; attempt++) {
          try {
            const etag = await putPart(part_urls[i], blob, (n) => { loaded[i] = n; report(); });
            parts[i] = { PartNumber: i + 1, ETag: etag };
            loaded[i] = blob.size; report();
            break;
          } catch (e) {
            loaded[i] = 0; report();
            if (attempt >= 3) throw e;
            await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, partCount) }, worker));
    await api.completeMultipart({ job_id, upload_id, parts });
    onProgress(100);
    return job_id;
  },

  // PUT the file straight to S3/R2 via the presigned url (bypasses our API).
  //
  // TIMED, because plain fetch() never times out. A real upload got stuck on this: one PUT out of
  // 48 stalled on a flaky mobile connection — no error, no progress, the await just never
  // resolved — and the whole sequential batch (and the screen above it) hung forever with nothing
  // for the user to act on. 45s covers a slow multi-megabyte photo on cellular; anything stuck
  // longer than that is dead, not slow.
  putToS3: async (url: string, file: Blob, contentType = "application/octet-stream") => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 45_000);
    try {
      const res = await fetch(url, { method: "PUT", body: file, headers: { "Content-Type": contentType }, signal: ctrl.signal });
      if (!res.ok) throw new Error(`upload failed: ${res.status}`);
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") throw new Error("upload timed out — check your connection");
      throw e;
    } finally {
      clearTimeout(t);
    }
  },

  /**
   * Upload many files to their presigned URLs with BOUNDED CONCURRENCY, one retry per file, and
   * no single failure blocking the rest. A sequential one-at-a-time loop is what actually hung: on
   * a real trip (48 photos) it left the screen showing "Uploading…" indefinitely with no way for
   * the user to know anything was wrong. This runs a handful at once (faster, and done before a
   * phone screen-locks and Android throttles the background tab), keeps going past an individual
   * failure, and reports exactly which files made it — so the caller can proceed with what
   * succeeded instead of losing the whole batch to one bad connection.
   */
  putAllToS3: async (
    uploads: { filename: string; upload_url: string }[],
    fileOf: (filename: string) => Blob | undefined,
    opts: { concurrency?: number; contentType?: string; onProgress?: (done: number, total: number) => void } = {},
  ): Promise<{ succeeded: string[]; failed: string[] }> => {
    const concurrency = opts.concurrency ?? 4;
    const succeeded: string[] = [];
    const failed: string[] = [];
    let done = 0;
    let i = 0;
    async function worker() {
      while (i < uploads.length) {
        const u = uploads[i++];
        const file = fileOf(u.filename);
        if (!file) { done++; continue; }
        try {
          await api.putToS3(u.upload_url, file, opts.contentType);
          succeeded.push(u.filename);
        } catch {
          // One retry — covers the ordinary transient blip; a second failure is a real problem,
          // not a fluke, so it's reported rather than tried a third time.
          try {
            await api.putToS3(u.upload_url, file, opts.contentType);
            succeeded.push(u.filename);
          } catch {
            failed.push(u.filename);
          }
        }
        opts.onProgress?.(++done, uploads.length);
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, uploads.length) }, worker));
    return { succeeded, failed };
  },

  // Same, but via XHR so we can report upload progress (0–100). fetch can't expose this.
  putToS3WithProgress: (url: string, file: Blob, contentType: string, onProgress: (pct: number) => void) =>
    new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", url);
      xhr.setRequestHeader("Content-Type", contentType);
      xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300) ? resolve() : reject(new Error(`upload failed (${xhr.status})`));
      xhr.onerror = () => reject(new Error("upload interrupted — check your connection"));
      xhr.ontimeout = () => reject(new Error("upload timed out"));
      xhr.send(file);
    }),

  // Photos-first front door: create a job from loose photos (no chat export).
  createPhotosUpload: (filenames: string[], lengthSec = 30) =>
    request<AddMediaResponse>(`/uploads/photos?length_sec=${lengthSec}`, { method: "POST", body: JSON.stringify(filenames) }),

  // Public runtime config — the unlock price shown in the UI (kept out of the bundle so it can be
  // corrected to match the payment page without a rebuild).
  config: () => request<{ price_label: string; currency: string }>("/config"),
  // A few of the group's messages, pasted (photos reels, before Create). "" removes them.
  setChat: (jobId: string, text: string) =>
    request<Job>(`/jobs/${jobId}/chat`, { method: "PUT", body: JSON.stringify({ text }) }),
  startIngest: (jobId: string) => request<Job>(`/jobs/${jobId}/ingest`, { method: "POST" }),
  getJob: (jobId: string) => request<Job>(`/jobs/${jobId}`),
  customize: (jobId: string, body: { template?: Template; music?: string; length?: Length }) =>
    request<Job>(`/jobs/${jobId}/customize`, { method: "POST", body: JSON.stringify(body) }),
  getPreview: (jobId: string) => request<{ url: string }>(`/jobs/${jobId}/preview`),
  // The compiled film for the LIVE in-browser preview (bar-synced slideshow). music_url arrives
  // relative to the API — join it here so the component can hand it straight to <Audio>.
  getFilm: async (jobId: string) => {
    const f = await request<import("./types").FilmData>(`/jobs/${jobId}/film`);
    return { ...f, music_url: `${BASE}${f.music_url}` };
  },
  stats: (jobId: string) => request<Stats>(`/jobs/${jobId}/stats`),
  progress: (jobId: string) => request<Progress>(`/jobs/${jobId}/progress`),

  // Add more photos to an existing reel — returns a presigned PUT per filename. After the client
  // finishes PUTting them, call mergeMedia() to re-cut the reel with the new shots folded in.
  addMedia: (jobId: string, filenames: string[]) =>
    request<AddMediaResponse>(`/jobs/${jobId}/media`, { method: "POST", body: JSON.stringify(filenames) }),
  // Uploads are in storage — ask the server to work out where they belong (Gemini). The editor
  // then polls the grid, so a photo shows its place within seconds instead of at the next re-roll.
  // Tell the server a shared reel was watched (and let it remember which one, so a reel this
  // viewer goes on to make can be credited back to the clip that brought them).
  clipViewed: (jobId: string) => request<{ ok: boolean }>(`/jobs/${jobId}/viewed`, { method: "POST" }),
  // "Create my reel" — the picks are in, run the expensive half against them.
  createReel: (jobId: string, edits: SelectionEdits) =>
    request<Job>(`/jobs/${jobId}/create`, { method: "POST", body: JSON.stringify(edits) }),
  placeStaged: (jobId: string) => request<Job>(`/jobs/${jobId}/media/place`, { method: "POST" }),
  // Un-add a staged photo (one that hasn't been folded into the reel yet).
  removeStaged: (jobId: string, filename: string) =>
    request<Job>(`/jobs/${jobId}/media?filename=${encodeURIComponent(filename)}`, { method: "DELETE" }),
  // Optionally carry the editor's current length/soundtrack so merging new photos doesn't revert them.
  mergeMedia: (jobId: string, edits?: SelectionEdits) =>
    request<Job>(`/jobs/${jobId}/merge`, { method: "POST", body: edits ? JSON.stringify(edits) : undefined }),

  // Fast path: change ONLY the closing-card text. Patches the plan + re-renders — no re-flow, no
  // Gemini/curation/face. The cut is byte-identical (the card is a fixed length).
  setClosing: (jobId: string, endLine: string) =>
    request<Job>(`/jobs/${jobId}/closing`, { method: "POST", body: JSON.stringify({ end_line: endLine }) }),

  // Soundtrack catalog + a streamable url so the picker can preview a track before choosing it.
  listTracks: () => request<Track[]>("/tracks"),
  trackAudioUrl: (id: string) => `${BASE}/tracks/${id}/audio`,

  checkout: (jobId: string) => request<{ checkout_url: string }>(`/jobs/${jobId}/checkout`, { method: "POST" }),
  listClips: () => request<ClipSummary[]>("/clips"),

  // Auth (Google sign-in) + the user's films. `next` = where to land after sign-in.
  googleLoginUrl: (next?: string) => `${BASE}/auth/google/login${next ? `?next=${encodeURIComponent(next)}` : ""}`,
  claimJob: (jobId: string) => request<Job>(`/jobs/${jobId}/claim`, { method: "POST" }),
  me: () => request<{ user: User | null }>("/auth/me"),
  logout: () => request<{ ok: boolean }>("/auth/logout", { method: "POST" }),
  listProjects: () => request<Project[]>("/projects"),

  // Advanced selection (Pro): fetch the grid items (with presigned thumbnail urls) and submit
  // edits to re-flow the cut.
  getGrid: (jobId: string) => request<GridItem[]>(`/jobs/${jobId}/grid`),
  select: (jobId: string, edits: SelectionEdits) =>
    request<Job>(`/jobs/${jobId}/select`, { method: "POST", body: JSON.stringify(edits) }),
  uploadMusic: (jobId: string, filename: string) =>
    request<{ filename: string; upload_url: string }>(`/jobs/${jobId}/music?filename=${encodeURIComponent(filename)}`, { method: "POST" }),
  // The song's PUT is done: find its beats now, in the background, so Create doesn't wait for it.
  analyzeMusic: (jobId: string, filename: string) =>
    request<{ queued: boolean }>(`/jobs/${jobId}/music/analyze?filename=${encodeURIComponent(filename)}`, { method: "POST" }),
};

export { BASE as API_BASE };

// Remember this reel as "the one I'm working on" the moment its job exists — BEFORE the upload
// finishes. If the upload stalls (backgrounding the app on mobile suspends the JS), the user
// never reaches /create, and without this the home page's "Continue your reel" chip still pointed
// at YESTERDAY's reel — silently sending them to the wrong film.
export function claimLastJob(jobId: string) {
  try { localStorage.setItem("tr-last-job", JSON.stringify({ id: jobId, t: Date.now() })); } catch { /* private mode */ }
  rememberReel(jobId);
}

// EVERY reel this browser has made, newest first. Signing in gives a durable, cross-device list
// (/projects); this local one is what makes a SECOND reel possible without an account — the app
// remembered exactly one before, so making another felt like it replaced the first.
export function rememberReel(jobId: string) {
  try {
    const list: string[] = JSON.parse(localStorage.getItem("tr-reels") || "[]");
    localStorage.setItem("tr-reels", JSON.stringify([jobId, ...list.filter((x) => x !== jobId)].slice(0, 30)));
  } catch { /* private mode */ }
}
export function myReels(): string[] {
  try {
    const list: string[] = JSON.parse(localStorage.getItem("tr-reels") || "[]");
    if (list.length) return list;
    // MIGRATION: reels made before the list existed are only remembered as `tr-last-job`. Without
    // this the library shows "no reels yet" to someone who plainly has one.
    const last = JSON.parse(localStorage.getItem("tr-last-job") || "null");
    if (last?.id) { rememberReel(last.id); return [last.id]; }
    return [];
  } catch { return []; }
}
export function forgetReel(jobId: string) {
  try {
    const list: string[] = JSON.parse(localStorage.getItem("tr-reels") || "[]");
    localStorage.setItem("tr-reels", JSON.stringify(list.filter((x) => x !== jobId)));
  } catch { /* private mode */ }
}
