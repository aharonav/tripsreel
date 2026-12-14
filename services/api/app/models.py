"""SQLAlchemy 2.0 models: User, Job, Clip."""
from __future__ import annotations
import uuid
from datetime import datetime
from sqlalchemy import String, Integer, Float, DateTime, ForeignKey, func
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship
from .state import JobState
from .schemas import Template, Length


def _id() -> str:
    return uuid.uuid4().hex


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_id)
    email: Mapped[str] = mapped_column(String, unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    jobs: Mapped[list["Job"]] = relationship(back_populates="user")


class Job(Base):
    __tablename__ = "jobs"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_id)
    user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    state: Mapped[JobState] = mapped_column(String, default=JobState.uploaded)

    template: Mapped[Template | None] = mapped_column(String, nullable=True)
    music: Mapped[str | None] = mapped_column(String, nullable=True)
    length: Mapped[Length] = mapped_column(String, default=Length.short)

    # S3 keys (source media auto-deleted after retention; renders kept).
    source_key: Mapped[str | None] = mapped_column(String, nullable=True)   # the .zip
    preview_key: Mapped[str | None] = mapped_column(String, nullable=True)
    hd_key: Mapped[str | None] = mapped_column(String, nullable=True)
    # Extra user-added camera-roll photos (comma-joined S3 keys); merged at ingest.
    extra_media_keys: Mapped[str | None] = mapped_column(String, nullable=True)
    # Advanced selection (Pro): the user's last SelectionEdits JSON (exclude/pin/order/
    # captions); the worker re-flows the cut from these without re-calling the LLM.
    edits_json: Mapped[str | None] = mapped_column(String, nullable=True)

    error: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    source_deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # What the reel IS after its latest cut — set by every preview render, so the library lists
    # reels by when they were last edited, with their real length and song (not the 30/60/90 the
    # user asked for, which a hand-picked cut can overshoot, or the creation date).
    edited_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    duration_sec: Mapped[float | None] = mapped_column(Float, nullable=True)
    music_title: Mapped[str | None] = mapped_column(String, nullable=True)

    @property
    def has_chat(self) -> bool:
        """Did this reel come from a WhatsApp export? The .zip is the only way a chat gets in —
        loose photos arrive as extra_media_keys. The picker needs it to say the true thing about
        where its pre-selection came from."""
        return bool(self.source_key) and not str(self.source_key).startswith("photos://")

    @property
    def length_sec(self) -> int | None:
        """The reel length the user picked (30/60/90). It lives inside `edits_json`, but every
        surface that lists reels needs it — it's the one thing that tells two cuts of the same
        trip apart. Exposed as a column-like property so `from_attributes` serialises it."""
        import json as _json
        try:
            v = (_json.loads(self.edits_json) if self.edits_json else {}).get("length_sec")
            return int(v) if v else None
        except (ValueError, TypeError):
            return None

    @property
    def music_start_sec(self) -> float | None:
        """Where the user's own song starts (director mode). Lives in `edits_json` like length_sec;
        the editor needs it as the baseline its start slider diffs against."""
        import json as _json
        try:
            v = (_json.loads(self.edits_json) if self.edits_json else {}).get("music_start_sec")
            return float(v) if v is not None else None
        except (ValueError, TypeError):
            return None

    user: Mapped[User | None] = relationship(back_populates="jobs")
    clip: Mapped["Clip | None"] = relationship(back_populates="job", uselist=False)


class Event(Base):
    """The funnel, first-party and server-side.

    Deliberately NOT Google Analytics. The question that decides this product's growth is "when
    someone watches a shared reel, how often do they make their own?" — a cross-device, cross-session
    join between a clip view and a purchase. GA4 is weakest exactly there, mobile Safari and ad
    blockers eat a large slice of client-side tags, and none of it can be joined to the jobs and
    payments in this database. Four columns here answer it exactly, with no cookie banner and
    nothing for the browser to block.
    """
    __tablename__ = "events"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_id)
    name: Mapped[str] = mapped_column(String, index=True)        # clip_view | upload | checkout | paid
    job_id: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    # The clip that sent them here, if any — this is the whole share loop in one column.
    ref: Mapped[str | None] = mapped_column(String, nullable=True, index=True)
    meta: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), index=True)


class Clip(Base):
    __tablename__ = "clips"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_id)
    job_id: Mapped[str] = mapped_column(ForeignKey("jobs.id"))
    title: Mapped[str] = mapped_column(String, default="My Trip")
    thumbnail_key: Mapped[str | None] = mapped_column(String, nullable=True)
    duration_sec: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    job: Mapped[Job] = relationship(back_populates="clip")
