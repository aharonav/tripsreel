import pytest
from pydantic import ValidationError
from app.schemas import Template, Length, CustomizeRequest, JobResponse
from app.state import JobState


def test_enums_match_the_web_contract():
    assert {t.value for t in Template} == {"cinematic", "fun", "nostalgic"}
    assert {l.value for l in Length} == {"short", "long"}


def test_customize_accepts_partial_and_rejects_bad_enum():
    assert CustomizeRequest(template="fun").template == Template.fun
    assert CustomizeRequest().template is None
    with pytest.raises(ValidationError):
        CustomizeRequest(length="forever")


def test_job_response_round_trips_state():
    r = JobResponse(id="j1", state=JobState.previewed)
    assert r.state == JobState.previewed
    assert r.length == Length.short
