import pytest
from app import routers
from app.routers import payments
from app.models import Job
from app.state import JobState


class FakeDB:
    def __init__(self, job):
        self._job = job
        self.committed = False

    async def get(self, _model, _id):
        return self._job if self._job and self._job.id == _id else None

    async def commit(self):
        self.committed = True


def _job(state=JobState.previewed):
    j = Job()
    j.id = "j1"
    j.state = state
    return j


@pytest.fixture(autouse=True)
def _stub_enqueue(monkeypatch):
    calls = []
    async def fake_enqueue(task, *args):
        calls.append((task, args))
    monkeypatch.setattr(payments, "enqueue", fake_enqueue)
    return calls


async def test_completed_event_marks_paid_and_enqueues_hd(_stub_enqueue):
    job = _job()
    db = FakeDB(job)
    event = {"type": "checkout.session.completed",
             "data": {"object": {"metadata": {"job_id": "j1"}}}}
    advanced = await payments.handle_event(event, db)
    assert advanced is True
    assert job.state == JobState.paid
    assert db.committed
    assert _stub_enqueue == [("render_hd", ("j1",))]


async def test_ignores_non_completed_events(_stub_enqueue):
    db = FakeDB(_job())
    out = await payments.handle_event({"type": "payment_intent.created", "data": {"object": {}}}, db)
    assert out is False
    assert _stub_enqueue == []


async def test_idempotent_when_already_paid(_stub_enqueue):
    job = _job(state=JobState.paid)
    event = {"type": "checkout.session.completed",
             "data": {"object": {"metadata": {"job_id": "j1"}}}}
    assert await payments.handle_event(event, FakeDB(job)) is False
    assert _stub_enqueue == []
