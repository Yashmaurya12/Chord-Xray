import json
import shutil

import pytest
from fastapi import HTTPException

from app import main
from app.config import settings
from app.schemas.track import BeatGridCorrection, TrackAnalysis


TRACK_ID = "1ac1eaa627efd95e5f6bf06eececcaaeb32b1db8b167b99efca774cd9e35ccdd"


def _cached_fixture(tmp_path, monkeypatch):
    source = settings.cache_dir / TRACK_ID / "analysis.json"
    if not source.is_file():
        pytest.skip("The cached real-song fixture is not present on this machine")
    target = tmp_path / "analysis.json"
    shutil.copyfile(source, target)
    monkeypatch.setattr(main, "analysis_path_for", lambda _track_id: target)
    return source, target, target.read_bytes()


def test_legacy_grid_route_translates_cached_song_edit_to_sparse_overlay(tmp_path, monkeypatch):
    original_path, temp_analysis, base_bytes = _cached_fixture(tmp_path, monkeypatch)
    current = TrackAnalysis.model_validate_json(base_bytes)
    meter = int(current.meta.time_signature.split("/")[0])
    meter = meter if meter in (3, 4) else 4
    beats = list(current.beats)
    if len(beats) > 5:
        beats[4] += .025
    captured = {}

    def fake_derive(track_id, base, operations):
        captured["track_id"] = track_id
        captured["base"] = base
        captured["operations"] = operations
        return {"analysis": base.model_copy(update={"beats": beats}).model_dump(mode="json")}

    monkeypatch.setattr(main, "derive_track", fake_derive)
    result = main.correct_beat_grid(TRACK_ID, BeatGridCorrection(
        beats=beats, meter=meter, beat_one_index=0))

    assert result.track_id == TRACK_ID
    assert result.chords
    operation = captured["operations"][0]
    assert operation.type == "beatGrid.set"
    assert operation.payload["meter"] == meter
    assert operation.payload["anchorDeltas"][0]["timeSec"] == current.beats[4]
    assert operation.payload["anchorDeltas"][0]["deltaSec"] == pytest.approx(.025)
    assert "beats" not in operation.payload
    assert temp_analysis.read_bytes() == base_bytes
    assert original_path.read_bytes() == base_bytes


def test_failed_derive_keeps_cached_real_song_analysis_unchanged(tmp_path, monkeypatch):
    original_path, temp_analysis, base_bytes = _cached_fixture(tmp_path, monkeypatch)
    current = TrackAnalysis.model_validate_json(base_bytes)
    meter = int(current.meta.time_signature.split("/")[0])

    def fail(*_args, **_kwargs):
        raise RuntimeError("test failure")

    monkeypatch.setattr(main, "derive_track", fail)
    with pytest.raises(HTTPException) as error:
        main.correct_beat_grid(TRACK_ID, BeatGridCorrection(
            beats=current.beats, meter=meter if meter in (3, 4) else 4, beat_one_index=0))

    assert error.value.status_code == 422
    assert temp_analysis.read_bytes() == base_bytes
    assert not temp_analysis.with_suffix(".grid.tmp").exists()
    assert original_path.read_bytes() == base_bytes
