import json
import time
from pathlib import Path
from types import SimpleNamespace
import pytest

from app import config, queue_store
from app.storage_manager import delete_track, evict_cache, list_storage
from app import worker


def test_auto_device_prefers_cuda_then_mps(monkeypatch):
    fake_torch = SimpleNamespace(cuda=SimpleNamespace(is_available=lambda: True),
        backends=SimpleNamespace(mps=SimpleNamespace(is_available=lambda: True)))
    monkeypatch.setattr(config, "_REQUESTED_DEVICE", "auto")
    monkeypatch.setitem(__import__("sys").modules, "torch", fake_torch)
    assert config.select_device() == "cuda"
    fake_torch.cuda.is_available = lambda: False
    assert config.select_device() == "mps"
    fake_torch.backends.mps.is_available = lambda: False
    assert config.select_device() == "cpu"


def test_sqlite_queue_preserves_order_and_terminal_status(tmp_path):
    path = tmp_path / "jobs.sqlite3"
    queue_store.enqueue(path, "first")
    queue_store.enqueue(path, "second")
    assert queue_store.claim(path) == "first"
    queue_store.set_status(path, "first", "completed")
    assert queue_store.claim(path) == "second"
    assert queue_store.claim(path) is None


def test_storage_listing_eviction_and_active_protection(tmp_path, monkeypatch):
    monkeypatch.setattr(config.settings, "cache_dir", tmp_path / "cache")
    monkeypatch.setattr(config.settings, "cache_max_age_days", 10)
    monkeypatch.setattr(config.settings, "cache_max_gb", 100)
    old = config.settings.cache_dir / ("a" * 64)
    active = config.settings.cache_dir / ("b" * 64)
    for folder in (old, active):
        folder.mkdir(parents=True)
        (folder / "analysis.json").write_text(json.dumps({"meta": {"title": folder.name}}), encoding="utf-8")
        (folder / "source.wav").write_bytes(b"sample")
    old_time = time.time() - 20 * 86400
    for item in old.rglob("*"):
        import os
        os.utime(item, (old_time, old_time))
    os.utime(old, (old_time, old_time))
    summary = list_storage([active.name])
    assert len(summary["tracks"]) == 2
    with pytest.raises(ValueError):
        delete_track(active.name, [active.name])
    assert evict_cache([active.name])["removed"][0]["track_id"] == old.name
    assert old.exists() is False
    assert active.exists() is True


def test_queued_job_cancellation_is_persisted(tmp_path, monkeypatch):
    cache = tmp_path / "cache"
    storage = tmp_path / "storage"
    monkeypatch.setattr(config.settings, "cache_dir", cache)
    monkeypatch.setattr(config.settings, "storage_dir", storage)
    worker._JOBS.clear()
    record = worker.JobRecord(job_id="cancel-me", track_id="c" * 64, title="Test",
                              wav_path=tmp_path / "source.wav")
    worker._JOBS[record.job_id] = record
    worker._save_job(record)
    queue_store.enqueue(storage / "analysis_queue.sqlite3", record.job_id)
    response = worker.cancel_job(record.job_id)
    assert response.status.value == "cancelled"
    assert queue_store.claim(storage / "analysis_queue.sqlite3") is None
    worker._JOBS.pop(record.job_id)


def test_detailed_health_reports_setup_checks():
    from app.main import health_details
    details = health_details()
    assert {"ffmpeg", "yt_dlp", "demucs", "demucs_weights", "basic_pitch", "device", "disk", "prefetch"} <= set(details)
    assert details["device"]["selected"] in {"auto", "cpu", "cuda", "mps"}
