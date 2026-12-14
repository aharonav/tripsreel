from datetime import datetime, timezone
from app.services.retention import cutoff, _source_keys
from app.models import Job


def test_cutoff_subtracts_days():
    now = datetime(2026, 6, 20, tzinfo=timezone.utc)
    assert cutoff(now, 14).day == 6 and cutoff(now, 14).month == 6
    assert (now - cutoff(now, 14)).days == 14


def test_source_keys_includes_zip_and_extras():
    j = Job(id="j1")
    j.source_key = "sources/j1/chat.zip"
    j.extra_media_keys = "extra/j1/a.jpg,extra/j1/b.jpg"
    assert _source_keys(j) == ["sources/j1/chat.zip", "extra/j1/a.jpg", "extra/j1/b.jpg", "chats/j1.txt"]


def test_source_keys_handles_none():
    j = Job(id="j1")
    j.source_key = None
    j.extra_media_keys = None
    assert _source_keys(j) == ["chats/j1.txt"]   # pasted messages are always swept


def test_source_keys_photos_job_sweeps_photos_and_pasted_messages():
    j = Job(id="j2")
    j.source_key = "photos://j2"
    j.extra_media_keys = "extra/j2/a.jpg"
    assert _source_keys(j) == ["extra/j2/a.jpg", "chats/j2.txt"]
