"""Pydantic request/response models + the shared enums the web client mirrors."""
from __future__ import annotations
from enum import Enum
from datetime import datetime
from pydantic import BaseModel, ConfigDict
from .state import JobState


class Template(str, Enum):
    cinematic = "cinematic"
    fun = "fun"
    nostalgic = "nostalgic"


class Length(str, Enum):
    short = "short"   # free ~60s watermarked
    long = "long"     # paid up to 3 min HD


class CreateUploadResponse(BaseModel):
    job_id: str
    upload_url: str          # presigned S3 PUT for the .zip
    fields: dict[str, str] = {}


class AddMediaResponse(BaseModel):
    """Presigned PUT targets for user-added camera-roll photos (the 'add photos after the
    zip' feature). Solo v1; the same endpoint backs a future collection link."""
    job_id: str
    uploads: list["PresignedUpload"]


class PresignedUpload(BaseModel):
    filename: str
    upload_url: str
    fields: dict[str, str] = {}


class CustomizeRequest(BaseModel):
    template: Template | None = None
    music: str | None = None
    length: Length | None = None


class JobResponse(BaseModel):
    id: str
    state: JobState
    template: Template | None = None
    music: str | None = None
    length: Length = Length.short
    preview_url: str | None = None
    download_url: str | None = None
    error: str | None = None
    created_at: datetime | None = None
    length_sec: int | None = None       # the chosen reel length (30/60/90), from the user's edits
    music_start_sec: float | None = None  # where the user's own song starts (director mode)
    has_chat: bool = False              # came from a WhatsApp export, not loose photos
    # The latest cut as it actually came out (set by every preview render) — the library's truth.
    edited_at: datetime | None = None
    duration_sec: float | None = None
    music_title: str | None = None

    model_config = ConfigDict(from_attributes=True)


class PreviewResponse(BaseModel):
    url: str


class SelectionEditsRequest(BaseModel):
    """Advanced selection (Pro) — the user's tweaks to the AI cut. Mirrors the engine's
    SelectionEdits; the worker re-flows the EditPlan from these deterministically."""
    exclude: list[str] = []                       # media removed from the cut
    pin: list[str] = []                           # media force-included
    order: list[str] = []                         # desired journey order (subset ok)
    captions: dict[str, str | None] = {}          # caption overrides (null clears)
    length_sec: int | None = None                 # re-cut at this reel length (30/60/90); None = keep
    vibe: str | None = None                        # soundtrack vibe (edm/chill/cinematic/feelgood/ai/upload); None = keep
    custom_music: str | None = None                # uploaded track filename (when vibe='upload')
    track_id: str | None = None                    # an exact catalog track the user chose (beats `vibe`)
    feature: str | None = None                     # the shot the user chose to BE the drop (hero moment)
    # Tap-to-place: added filename → the FILE it should play after. Filenames on both sides, because
    # every re-plan renumbers media ids. Empty = "put my uploads at the end of the trip" (default).
    placements: dict[str, str] = {}
    open_title: str | None = None                  # opener title override (the trip name; date stays auto)
    end_line: str | None = None                    # the group's sign-off, drawn over the closing group shot
    # Tap-to-focus: mediaId -> the point the user tapped (0..1 fractions of the SOURCE photo), for
    # a subject with no face to detect (a kitesurfer far out on the water). The zoom LEVEL is one
    # fixed constant applied engine-side (ZOOM_FOCUS_LEVEL) — only the point travels over the wire.
    zoom_focus: dict[str, dict] = {}
    # DIRECTOR MODE: "director" = the user ordered the shots; `order` is the whole reel in play order
    # and nothing reorders it (engine: story/director.ts). None/"story" = the AI's cut.
    mode: str | None = None
    # The starred shots, in play order — the first is the drop, each lands on a musical accent.
    highlights: list[str] = []
    # Where the user's own song starts (seconds into the track). None = the engine picks.
    music_start_sec: float | None = None


class StatsResponse(BaseModel):
    """Real counts from the ingested timeline (for the generating screen). ready=False until
    the plan stage has produced the timeline."""
    ready: bool = False
    messages: int = 0
    photos: int = 0
    videos: int = 0
    kept: int = 0


class GridItemOut(BaseModel):
    """One cell of the Advanced selection grid (mirrors the engine's GridItem) plus a
    presigned thumbnail URL the UI shows."""
    mediaId: str
    file: str | None = None
    timestamp: str | None = None
    included: bool
    mustInclude: bool
    greyed: bool
    dropReason: str | None = None
    role: str | None = None
    isDrop: bool = False
    highlight: bool = False                        # director mode: a starred shot
    caption: str | None = None
    thumb_url: str | None = None
    # The ~1280px variant (previews/), for the tap-to-focus editor — a 320px thumb is too small to
    # see (let alone tap precisely on) a subject that's genuinely small in the frame.
    preview_url: str | None = None
    # A photo the user just added that hasn't been folded into the reel yet (it enters the
    # timeline on the next re-roll). Shown in the strip immediately so "I uploaded two photos
    # and can't see them" can't happen — but not selectable until it's real.
    staged: bool = False
    # WHERE THE AI WOULD PUT THIS SHOT IF IT HAD ROOM. The planner's own ordering (curation.json:
    # the chosen moments, then the reserve it kept back), so the editor can grow the selection the
    # way the planner would when the user asks for a longer reel — rather than picking for itself.
    # None = not in the AI's list at all (it never wanted this one).
    ai_rank: int | None = None
    # Where an added photo will land: the FILE it follows, and that shot's day — so the strip can
    # say "Jun 4" on a photo that has no capture time of its own.
    placed_after: str | None = None
    placed_day: str | None = None
    # A photo the USER added from their camera roll (at any point). Marked forever, so after the
    # merge folds it in they can still tell their own additions from the chat's photos.
    mine: bool = False
    # This shot's manual tap-to-focus point, if one is set — so re-opening the editor shows the
    # marker where it already was, and the client can re-send it on the next re-roll without the
    # user re-tapping every shot they'd already zoomed.
    zoom_focus: dict | None = None


class CheckoutResponse(BaseModel):
    checkout_url: str


class ProjectSummary(BaseModel):
    """A user's film (job) for the 'My projects' page."""
    id: str
    state: JobState
    created_at: datetime | None = None
    preview_url: str | None = None
    download_url: str | None = None
    length_sec: int | None = None       # the reel's chosen length — how a user tells two apart
    edited_at: datetime | None = None
    duration_sec: float | None = None
    music_title: str | None = None

    model_config = ConfigDict(from_attributes=True)


class ClipSummary(BaseModel):
    id: str
    title: str
    thumbnail_url: str | None = None
    download_url: str | None = None
    created_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


AddMediaResponse.model_rebuild()
