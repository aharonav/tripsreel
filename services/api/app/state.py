"""Job state machine (design spec §2). A job advances through the pipeline; only the
transitions below are legal. Kept dependency-free so it's trivially unit-testable."""
from __future__ import annotations
from enum import Enum


class JobState(str, Enum):
    uploaded = "uploaded"     # .zip in S3, nothing processed
    ingested = "ingested"     # Timeline built
    planned = "planned"       # StoryBrief + EditPlan produced
    previewed = "previewed"   # low-res watermarked preview rendered (free tier)
    paid = "paid"             # Stripe unlock succeeded
    rendered = "rendered"     # HD render done (paid)
    failed = "failed"         # any stage errored


# Allowed forward transitions. `failed` is reachable from any non-terminal state.
_ALLOWED: dict[JobState, set[JobState]] = {
    JobState.uploaded: {JobState.ingested},
    JobState.ingested: {JobState.planned},
    JobState.planned: {JobState.previewed, JobState.rendered},
    # previewed → planned is a legal "rework": customize / Advanced selection re-flows the
    # cut and re-renders the preview before the user pays.
    JobState.previewed: {JobState.paid, JobState.planned, JobState.rendered},
    JobState.paid: {JobState.rendered},
    # A PURCHASED reel can still be edited — the product promises "editing re-renders your HD
    # (free)", and `rendered` being terminal made that a lie: /select and /merge 409'd, so the
    # progress card appeared and vanished with no explanation. Re-planning takes it back to
    # `planned`; render_preview then walks it previewed → paid → rendered on its own, because
    # `hd_key` proves this reel was already paid for.
    JobState.rendered: {JobState.planned},
    JobState.failed: set(),
}

# `previewed`/`planned` → `rendered` above is the ROLLBACK: if re-editing a paid reel fails, we put
# the job back on the HD it already has rather than marking it failed and hiding what it bought.
TERMINAL = {JobState.rendered, JobState.failed}


class IllegalTransition(ValueError):
    pass


def can_transition(src: JobState, dst: JobState) -> bool:
    if src == dst:
        return True  # idempotent: re-setting the current state is a no-op (e.g. planned→planned)
    if dst == JobState.failed:
        return src not in TERMINAL
    return dst in _ALLOWED[JobState(src)]


def transition(src: JobState, dst: JobState) -> JobState:
    """Return dst if the move is legal, else raise. The single choke point every state
    change must go through — no router or worker mutates `job.state` directly."""
    if not can_transition(src, dst):
        # `src`/`dst` may arrive as plain strings (the column is String) — don't assume `.value`.
        sv = getattr(src, "value", src); dv = getattr(dst, "value", dst)
        raise IllegalTransition(f"illegal job transition {sv} -> {dv}")
    return dst
