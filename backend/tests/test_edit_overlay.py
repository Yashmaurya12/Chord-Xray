import json

import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.schemas.edits import EditOperation
from app.schemas.track import (ChordEvent, NotesByInstrument, StemUrls, TrackAnalysis, TrackMeta)
from app.services import edit_overlay
from app import storage_manager
from app import main


def make_track():
    return TrackAnalysis(
        track_id="a" * 64,
        meta=TrackMeta(title="Cached test track", duration_sec=8, bpm=120, time_signature="4/4"),
        stems=StemUrls(vocals="", guitar="", bass="", drums=""),
        beats=[index * 0.5 for index in range(16)],
        bar_boundaries=[0, 2, 4, 6, 8],
        chords=[ChordEvent(start_sec=0, end_sec=2, symbol="Am", fingering_frets=[-1, 0, 2, 2, 1, 0], confidence=.8)],
        notes=NotesByInstrument(),
        arrangement=None,
    )


def operation(op_id, group_id, op_type, payload, anchor=None):
    return EditOperation(opId=op_id, groupId=group_id, type=op_type,
                         createdAt="2026-12-06T00:00:00Z", anchor=anchor, payload=payload)


def test_sparse_grid_correction_builds_bar_boundaries_and_keeps_beat_array_out_of_operation():
    base = make_track()
    op = operation("grid-1", "grid-group", "beatGrid.set", {
        "meter": 4,
        "beatOneTimeSec": .5,
        "anchorDeltas": [{"timeSec": 4.0, "deltaSec": .05}],
    })

    grid, resolutions = edit_overlay._make_grid(base, [edit_overlay._safe_operation(op, [])])

    assert len(grid["beats"]) == len(base.beats)
    assert grid["beats"][8] == pytest.approx(4.05)
    assert grid["bars"] == [0.0, 0.5, 2.5, 4.5, 6.5, 8.0]
    assert resolutions["grid-1"]["status"] == "applied"
    assert "beats" not in op.payload


def test_sparse_tempo_override_rescales_the_derived_grid():
    base = make_track()
    op = operation("tempo-1", "tempo-group", "beatGrid.set", {"tempoDeltaBpm": 10},
                   {"startSec": 0, "toleranceBeats": 0.5})

    grid, resolutions = edit_overlay._make_grid(base, [edit_overlay._safe_operation(op, [])])

    assert grid is not None
    assert grid["beats"][8] == pytest.approx(4 * 120 / 130)
    assert resolutions["tempo-1"]["status"] == "applied"
    assert "beats" not in op.payload


def test_grid_anchor_outside_half_beat_is_unresolved_not_moved():
    op = operation("grid-1", "grid-group", "beatGrid.set", {
        "anchorDeltas": [{"timeSec": 20.0, "deltaSec": .1}],
    })
    grid, resolutions = edit_overlay._make_grid(make_track(), [edit_overlay._safe_operation(op, [])])

    assert grid is None
    assert resolutions["grid-1"]["status"] == "unresolved"


def test_append_only_undo_redo_fold_targets_whole_group():
    chord = operation("edit-1", "group-1", "chord.set", {"symbol": "C"})
    undo = operation("undo-1", "history-1", "history.undo", {"targetGroupId": "group-1"})
    redo = operation("redo-1", "history-2", "history.redo", {"targetUndoOpId": "undo-1"})
    operations = [chord, undo, redo]

    effective, warnings = edit_overlay.effective_operations(operations)

    assert [item["opId"] for item in effective] == ["edit-1"]
    assert not warnings
    assert len(operations) == 3


def test_stale_redo_cannot_reactivate_an_edit_after_a_later_undo():
    operations = [
        operation("edit-1", "group-1", "chord.set", {"symbol": "C"}),
        operation("undo-1", "history-1", "history.undo", {"targetGroupId": "group-1"}),
        operation("redo-1", "history-2", "history.redo", {"targetUndoOpId": "undo-1"}),
        operation("undo-2", "history-3", "history.undo", {"targetGroupId": "group-1"}),
        operation("redo-stale", "history-4", "history.redo", {"targetUndoOpId": "undo-1"}),
    ]

    effective, warnings = edit_overlay.effective_operations(operations)

    assert effective == []
    assert any("latest active undo" in warning for warning in warnings)


def test_redo_is_lifo_and_a_new_edit_clears_the_redo_action():
    operations = [
        operation("edit-1", "group-1", "chord.set", {"symbol": "C"}),
        operation("undo-1", "history-1", "history.undo", {"targetGroupId": "group-1"}),
        operation("edit-2", "group-2", "tab.set", {"action": "delete", "note": None}, {"startSec": 1}),
        operation("redo-1", "history-2", "history.redo", {"targetUndoOpId": "undo-1"}),
    ]

    effective, warnings = edit_overlay.effective_operations(operations)

    assert [item["opId"] for item in effective] == ["edit-2"]
    assert any("latest active undo" in warning for warning in warnings)


def test_multiple_undo_redo_actions_fold_in_stack_order():
    operations = [
        operation("edit-1", "group-1", "chord.set", {"symbol": "C"}),
        operation("edit-2", "group-2", "loop.set", {"enabled": True, "startSec": 1, "endSec": 2}),
        operation("undo-2", "history-1", "history.undo", {"targetGroupId": "group-2"}),
        operation("undo-1", "history-2", "history.undo", {"targetGroupId": "group-1"}),
        operation("redo-1", "history-3", "history.redo", {"targetUndoOpId": "undo-1"}),
        operation("redo-2", "history-4", "history.redo", {"targetUndoOpId": "undo-2"}),
    ]

    effective, warnings = edit_overlay.effective_operations(operations)

    assert [item["opId"] for item in effective] == ["edit-1", "edit-2"]
    assert not warnings


def test_undo_remains_effective_after_reanalysis_rebuilds_derived_cache(tmp_path, monkeypatch):
    base = make_track()
    monkeypatch.setattr(settings, "cache_dir", tmp_path)
    monkeypatch.setattr(edit_overlay, "_derive", lambda _track_id, current, _ops: (current, []))
    edit = operation("edit-1", "group-1", "chord.set", {"symbol": "C"}, {"startSec": 0})
    undo = operation("undo-1", "history-1", "history.undo", {"targetGroupId": "group-1"})
    edit_overlay.derive_track(base.track_id, base, [edit, undo])

    reanalyzed = base.model_copy(update={"chords": [base.chords[0].model_copy(update={"symbol": "G"})]})
    edit_overlay.invalidate_derived_cache(base.track_id)
    result = edit_overlay.derive_track(base.track_id, reanalyzed, [edit, undo])

    assert result["analysis"]["chords"][0]["symbol"] == "G"
    assert result["effectiveOperationsHash"] == edit_overlay.derive_track(base.track_id, reanalyzed, [])["effectiveOperationsHash"]


def test_unknown_operation_is_ignored_and_warned_without_interpreting_payload():
    unknown = operation("future-1", "future-group", "some.future.command", {"script": "do not run"})

    effective, warnings = edit_overlay.effective_operations([unknown])

    assert effective == []
    assert warnings == ["Ignored unknown operation type: some.future.command"]


def test_chord_edits_resolve_by_audio_time_and_report_shift_or_unresolved():
    base = make_track()
    shifted = operation("chord-1", "chord-group", "chord.set", {"sourceSymbol": "Am", "symbol": "C"},
                        {"startSec": 0.1, "endSec": 2.1, "toleranceBeats": 0.5})
    changed, resolutions = edit_overlay._derive(base.track_id, base,
        [edit_overlay._safe_operation(shifted, [])])
    assert changed.chords[0].symbol == "C"
    assert resolutions[0]["status"] == "applied-shifted"

    unresolved = operation("chord-2", "chord-group-2", "chord.set", {"symbol": "G"},
                           {"startSec": 1.0, "endSec": 3.0, "toleranceBeats": 0.5})
    unchanged, resolutions = edit_overlay._derive(base.track_id, base,
        [edit_overlay._safe_operation(unresolved, [])])
    assert unchanged.chords[0].symbol == "Am"
    assert resolutions[0]["status"] == "unresolved"


def test_later_chord_edit_is_reported_as_superseding_the_same_time_range():
    base = make_track()
    first = operation("chord-1", "group-1", "chord.set", {"symbol": "C"},
                      {"startSec": 0, "endSec": 2})
    second = operation("chord-2", "group-2", "chord.set", {"symbol": "G"},
                       {"startSec": 0, "endSec": 2})
    derived, resolutions = edit_overlay._derive(base.track_id, base,
        [edit_overlay._safe_operation(first, []), edit_overlay._safe_operation(second, [])])
    assert derived.chords[0].symbol == "G"
    assert [item["status"] for item in resolutions] == ["superseded", "applied"]


def test_repeat_chord_edit_uses_only_saved_reviewed_time_ranges():
    base = make_track().model_copy(update={"chords": [
        ChordEvent(start_sec=0, end_sec=2, symbol="Am", fingering_frets=[-1, 0, 2, 2, 1, 0], confidence=.8),
        ChordEvent(start_sec=2, end_sec=4, symbol="F", fingering_frets=[1, 3, 3, 2, 1, 1], confidence=.8),
        ChordEvent(start_sec=4, end_sec=6, symbol="Am", fingering_frets=[-1, 0, 2, 2, 1, 0], confidence=.8),
        ChordEvent(start_sec=6, end_sec=8, symbol="G", fingering_frets=[3, 2, 0, 0, 0, 3], confidence=.8),
    ]})
    reviewed = operation("repeat-1", "repeat-group", "chord.repeatSet", {
        "sourceSymbol": "Am", "symbol": "C", "signature": "Am|F", "slot": 0,
        "targets": [{"startSec": 0, "endSec": 2}, {"startSec": 4, "endSec": 6}],
    }, {"startSec": 0, "endSec": 2})

    derived, resolutions = edit_overlay._derive(base.track_id, base, [edit_overlay._safe_operation(reviewed, [])])

    assert [chord.symbol for chord in derived.chords] == ["C", "F", "C", "G"]
    assert resolutions == [{"opId": "repeat-1", "groupId": "repeat-group", "status": "applied", "message": None}]


def test_repeat_edit_with_one_unmatched_reviewed_range_changes_no_bars():
    base = make_track()
    reviewed = operation("repeat-1", "repeat-group", "chord.repeatSet", {
        "symbol": "C", "targets": [{"startSec": 0, "endSec": 2}, {"startSec": 7, "endSec": 8}],
    }, {"startSec": 0, "endSec": 2})

    derived, resolutions = edit_overlay._derive(base.track_id, base, [edit_overlay._safe_operation(reviewed, [])])

    assert [chord.symbol for chord in derived.chords] == ["Am"]
    assert resolutions[0]["status"] == "unresolved"


def test_clearing_a_loop_is_an_explicit_resolvable_operation():
    base = make_track()
    active = operation("loop-set", "loop-group", "loop.set",
        {"enabled": True, "startSec": 1, "endSec": 2})
    clear = operation("loop-clear", "clear-group", "loop.set", {"clear": True, "enabled": False})
    derived, resolutions = edit_overlay._derive(base.track_id, base,
        [edit_overlay._safe_operation(active, []), edit_overlay._safe_operation(clear, [])])
    assert derived.track_id == "a" * 64
    assert [item["status"] for item in resolutions] == ["superseded", "applied"]


def test_derive_endpoint_rejects_an_overlay_for_another_audio_hash(tmp_path, monkeypatch):
    base = make_track()
    analysis_path = tmp_path / "analysis.json"
    analysis_path.write_text(base.model_dump_json(), encoding="utf-8")
    monkeypatch.setattr(main, "analysis_path_for", lambda _track_id: analysis_path)
    monkeypatch.setattr(main, "active_track_ids", lambda: set())
    client = TestClient(main.app)

    response = client.post(f"/api/tracks/{base.track_id}/derive", json={
        "schemaVersion": 1, "audioHash": "b" * 64, "revision": 0, "operations": [],
    })

    assert response.status_code == 409
    assert "audio hash" in response.json()["detail"]


def test_derived_cache_uses_audio_and_effective_operations_not_revision(tmp_path, monkeypatch):
    base = make_track()
    monkeypatch.setattr(settings, "cache_dir", tmp_path)
    calls = []

    def build(_track_id, current, operations):
        calls.append(operations)
        return current, []

    monkeypatch.setattr(edit_overlay, "_derive", build)
    op = operation("edit-1", "group-1", "chord.set", {
        "symbol": "C", "sourceSymbol": "Am",
    })

    first = edit_overlay.derive_track(base.track_id, base, [op])
    second = edit_overlay.derive_track(base.track_id, base, [op])

    assert first["cacheKey"] == second["cacheKey"]
    assert first["effectiveOperationsHash"] == second["effectiveOperationsHash"]
    assert len(calls) == 1
    cached_files = list((tmp_path / base.track_id / "derived").glob("*.json"))
    assert len(cached_files) == 1
    assert json.loads(cached_files[0].read_text(encoding="utf-8"))["analysis"]["track_id"] == base.track_id


def test_derived_cache_key_changes_when_effective_edit_changes(tmp_path, monkeypatch):
    base = make_track()
    monkeypatch.setattr(settings, "cache_dir", tmp_path)
    monkeypatch.setattr(edit_overlay, "_derive", lambda _track_id, current, _ops: (current, []))
    first = edit_overlay.derive_track(base.track_id, base, [operation("e1", "g1", "chord.set", {"symbol": "C"})])
    second = edit_overlay.derive_track(base.track_id, base, [operation("e2", "g2", "chord.set", {"symbol": "G"})])
    assert first["cacheKey"] != second["cacheKey"]


def test_legacy_cache_marker_is_a_sidecar_and_does_not_change_analysis_bytes(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "cache_dir", tmp_path)
    base = make_track()
    track_dir = tmp_path / base.track_id
    track_dir.mkdir()
    analysis_path = track_dir / "analysis.json"
    original = base.model_dump_json().encode("utf-8")
    analysis_path.write_bytes(original)

    marked = storage_manager.mark_legacy_cache_bases()

    marker = json.loads((track_dir / "base-provenance.json").read_text(encoding="utf-8"))
    assert marked == [base.track_id]
    assert marker["kind"] == "legacy-base"
    assert marker["gridEditHistory"] == "unknown"
    assert analysis_path.read_bytes() == original
