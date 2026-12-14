// Shared client types — mirror the FastAPI schemas (services/api/app/schemas.py).

export type JobState =
  | "uploaded" | "ingested" | "planned" | "previewed" | "paid" | "rendered" | "failed";

export type Template = "cinematic" | "fun" | "nostalgic";
export type Length = "short" | "long";

export interface Job {
  id: string;
  state: JobState;
  template?: Template | null;
  music?: string | null;
  length: Length;
  preview_url?: string | null;
  download_url?: string | null;
  error?: string | null;
  created_at?: string | null;
  length_sec?: number | null;
  /** Where the user's own song starts (director mode), from their edits. */
  music_start_sec?: number | null;
  /** The latest cut as it actually came out — set by every preview render. */
  edited_at?: string | null;
  duration_sec?: number | null;
  music_title?: string | null;
  has_chat?: boolean;
}

export interface CreateUploadResponse {
  job_id: string;
  upload_url: string;
  fields?: Record<string, string>;
}

export interface PresignedUpload {
  filename: string;
  upload_url: string;
  fields?: Record<string, string>;
}

export interface AddMediaResponse {
  job_id: string;
  uploads: PresignedUpload[];
}

export interface ClipSummary {
  id: string;
  title: string;
  thumbnail_url?: string | null;
  download_url?: string | null;
  created_at?: string | null;
}

// Advanced selection (Pro) — mirrors the engine's GridItem + SelectionEdits.
export type Role = "hook" | "journey" | "peak" | "send_off";

export interface GridItem {
  mediaId: string;
  file?: string;
  timestamp?: string;
  included: boolean;
  mustInclude: boolean;
  greyed: boolean;        // quality-gated out (blurry/dup/screenshot)
  dropReason?: string;
  role?: Role;
  isDrop?: boolean;       // currently the drop / hero moment
  caption?: string;
  thumb_url?: string | null;
  preview_url?: string | null;   // ~1280px, for the tap-to-focus editor
  // Just-uploaded photo, not yet folded into the reel (enters on the next re-roll).
  staged?: boolean;
  // Where an added photo will land — the file it follows, and that shot's day.
  /** The planner's own ordering (its chosen moments, then its reserve). null = never wanted. */
  ai_rank?: number | null;
  placed_after?: string | null;
  placed_day?: string | null;
  // A photo YOU added from the camera roll — marked for the life of the reel.
  mine?: boolean;
  // This shot's manual tap-to-focus point, if one is set.
  zoom_focus?: { x: number; y: number } | null;
  // Director mode: a starred shot (holds longer, hits on a musical accent).
  highlight?: boolean;
}

export interface SelectionEdits {
  // Tap-to-place: added filename → the file it should play after (see EditorView).
  placements?: Record<string, string>;
  exclude?: string[];
  pin?: string[];
  order?: string[];
  captions?: Record<string, string | null>;
  length_sec?: number; // re-cut at this reel length (30/60/90)
  vibe?: string;       // soundtrack vibe (edm/chill/cinematic/feelgood/ai/upload)
  custom_music?: string; // uploaded track filename (when vibe='upload')
  end_line?: string;     // the group's sign-off, drawn over the closing group shot ("" clears it)
  track_id?: string;     // an exact catalog track the user picked (beats `vibe`)
  feature?: string;      // the shot the user chose to BE the drop (hero moment)
  open_title?: string;   // opener title override (the trip name; date stays auto)
  // Tap-to-focus: mediaId -> the point tapped (0..1 fractions of the SOURCE photo). The zoom level
  // is one fixed constant, applied engine-side — only the point travels over the wire.
  zoom_focus?: Record<string, { x: number; y: number }>;
  // DIRECTOR MODE: "director" = the user ordered the shots; `order` is the whole reel in play
  // order and nothing reorders it. The stars land on the music's accents; the first is the drop.
  mode?: "director" | "story";
  highlights?: string[];
  // Where the user's own song starts (seconds into the track).
  music_start_sec?: number;
}

// A soundtrack the user can pick in the editor (GET /tracks).
export interface Track {
  id: string;
  title: string;
  style: string;        // Dance | Feel-good | Chill | Cinematic
  bpm: number;
  duration_sec: number;
  matches: string[];    // destinations this track suits (empty = works anywhere)
}

export interface Stats { ready: boolean; messages: number; photos: number; videos: number; kept: number; }
export interface Progress { pct: number; label: string; state: string; }

export interface User { id: string; email: string; }

export interface Project {
  id: string;
  state: JobState;
  length_sec?: number | null;   // 30/60/90 — what tells two cuts of the same trip apart
  created_at?: string | null;
  edited_at?: string | null;    // the latest finished cut — the library orders by this
  duration_sec?: number | null;
  music_title?: string | null;
  preview_url?: string | null;
  download_url?: string | null;
}

// The free preview is ready to watch from this state onward (never gate the preview).
export const PREVIEW_READY: JobState[] = ["previewed", "paid", "rendered"];
// The LIVE preview (compiled film played in the browser) exists from `planned` — before the mp4
// finishes rendering. This is what lets the editor open a minute earlier and re-rolls feel instant.
export const FILM_READY: JobState[] = ["planned", "previewed", "paid", "rendered"];

// GET /jobs/{id}/film — everything the live bar-synced preview needs to play the reel.
export interface FilmData {
  film: { fps: number; totalFrames: number; segments: Record<string, unknown>[]; [k: string]: unknown };
  width: number; height: number;
  media: Record<string, string>;     // mediaId → signed URL
  music_url: string;                 // relative to the API base
  music_start_sec: number;
  plan_version: number;
}
// Terminal failure.
export const FAILED: JobState = "failed";
