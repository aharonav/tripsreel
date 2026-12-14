import pytest
from app.state import JobState, transition, can_transition, IllegalTransition


def test_happy_path_is_legal():
    seq = [
        JobState.uploaded, JobState.ingested, JobState.planned,
        JobState.previewed, JobState.paid, JobState.rendered,
    ]
    for src, dst in zip(seq, seq[1:]):
        assert transition(src, dst) == dst


def test_previewed_can_rework_to_planned():
    # customize / Advanced selection re-flows the cut + re-renders before payment.
    assert can_transition(JobState.previewed, JobState.planned)
    assert transition(JobState.previewed, JobState.planned) == JobState.planned


def test_cannot_skip_states():
    assert not can_transition(JobState.uploaded, JobState.planned)
    assert not can_transition(JobState.ingested, JobState.previewed)
    with pytest.raises(IllegalTransition):
        transition(JobState.uploaded, JobState.paid)


def test_a_paid_reel_can_be_re_edited():
    # The product offers an Edit button on a PURCHASED reel and promises the HD is re-rendered
    # free. `rendered` being terminal made that a lie — /select and /merge answered 409 and the
    # progress card vanished with no explanation. Re-editing walks rendered → planned → previewed
    # → paid → rendered, with `hd_key` (not the state) carrying the proof of purchase.
    assert transition(JobState.rendered, JobState.planned) == JobState.planned
    assert can_transition(JobState.previewed, JobState.paid)


def test_a_failed_re_edit_falls_back_to_the_paid_film():
    # If re-cutting a paid reel breaks, the job goes BACK to the HD it already has rather than to
    # `failed`, which would hide the download the user bought (see tasks._fail).
    assert can_transition(JobState.planned, JobState.rendered)
    assert can_transition(JobState.previewed, JobState.rendered)


def test_cannot_advance_from_terminal():
    assert not can_transition(JobState.rendered, JobState.paid)   # no double charge
    assert not can_transition(JobState.failed, JobState.ingested)
    with pytest.raises(IllegalTransition):
        transition(JobState.rendered, JobState.failed)


def test_any_nonterminal_can_fail():
    for s in (JobState.uploaded, JobState.ingested, JobState.planned, JobState.previewed, JobState.paid):
        assert can_transition(s, JobState.failed)
