import json
import shutil
from pathlib import Path

import pytest
from fastapi import HTTPException

from app import main
from app.config import settings
from app.schemas.track import BeatGridCorrection


TRACK_ID = "1ac1eaa627efd95e5f6bf06eececcaaeb32b1db8b167b99efca774cd9e35ccdd"


def test_corrected_grid_rebuilds_from_cached_real_song_without_touching_cache(tmp_path, monkeypatch):
    cache = settings.cache_dir / TRACK_ID
    analysis_path = cache / "analysis.json"
    required = [analysis_path, cache / "source.wav", cache / "stems" / "other.mp3",
                cache / "stems" / "bass.mp3", cache / "stems" / "drums.mp3"]
    if not all(path.is_file() for path in required):
        pytest.skip("The cached real-song fixture is not present on this machine")

    original_json = analysis_path.read_bytes()
    temp_analysis = tmp_path / "analysis.json"
    shutil.copyfile(analysis_path, temp_analysis)
    monkeypatch.setattr(main, "analysis_path_for", lambda _track_id: temp_analysis)
    current = json.loads(original_json)
    meter = int(current["meta"]["time_signature"].split("/")[0])
    meter = meter if meter in (3, 4) else 4
    beats = current["beats"]
    correction = BeatGridCorrection(beats=beats, meter=meter, beat_one_index=0)

    updated = main.correct_beat_grid(TRACK_ID, correction)

    expected_bars = sorted({0.0, current["meta"]["duration_sec"], *[
        round(beat, 3) for index, beat in enumerate(beats)
        if index % meter == 0 and 0 < beat < current["meta"]["duration_sec"]
    ]})
    assert updated.track_id == TRACK_ID
    assert updated.meta.time_signature == f"{meter}/4"
    assert updated.bar_boundaries == expected_bars
    assert updated.chords
    assert updated.arrangement and updated.arrangement["sections"]
    assert updated.notes == main.TrackAnalysis.model_validate_json(original_json).notes
    assert json.loads(temp_analysis.read_text(encoding="utf-8"))["track_id"] == TRACK_ID
    assert analysis_path.read_bytes() == original_json


def test_failed_grid_rebuild_keeps_cached_real_song_analysis(tmp_path, monkeypatch):
    cache = settings.cache_dir / TRACK_ID
    analysis_path = cache / "analysis.json"
    if not analysis_path.is_file():
        pytest.skip("The cached real-song fixture is not present on this machine")
    original = analysis_path.read_bytes()
    temp_analysis = tmp_path / "analysis.json"
    shutil.copyfile(analysis_path, temp_analysis)
    monkeypatch.setattr(main, "analysis_path_for", lambda _track_id: temp_analysis)
    monkeypatch.setattr(main, "analyze_stems", lambda *_args, **_kwargs: (_ for _ in ()).throw(RuntimeError("test failure")))
    data = json.loads(original)
    meter = int(data["meta"]["time_signature"].split("/")[0])

    with pytest.raises(HTTPException) as error:
        main.correct_beat_grid(TRACK_ID, BeatGridCorrection(
            beats=data["beats"], meter=meter if meter in (3, 4) else 4, beat_one_index=0))

    assert error.value.status_code == 422
    assert temp_analysis.read_bytes() == original
    assert not temp_analysis.with_suffix(".grid.tmp").exists()
    assert analysis_path.read_bytes() == original
