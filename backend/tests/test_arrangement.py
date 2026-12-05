from types import SimpleNamespace

import numpy as np
from app.schemas.track import ChordEvent

from app.services.arrangement import find_loop, vote_bars
from app.services.guitar_tabs import verify_onsets
from app.services.harmony import viterbi


def test_majority_vote_repairs_one_wrong_bar():
    loop = ["G", "D", "Em", "C"]
    result = find_loop(loop + ["G", "D", "F", "C"] + loop)
    assert result.symbols == loop
    assert result.starts == [0, 4, 8]


def test_shortest_period_and_too_little_evidence():
    assert find_loop(["G", "C"] * 4).symbols == ["G", "C"]
    assert find_loop(["G", "", "C", "D"]) is None


def test_bar_vote_ignores_passing_chord():
    events = [SimpleNamespace(start_sec=0, end_sec=1.85, symbol="G", confidence=.8),
              SimpleNamespace(start_sec=1.85, end_sec=2, symbol="Ab", confidence=.95)]
    assert vote_bars(events, [0, 2], .5) == ["G"]


def test_viterbi_smooths_single_competing_beat():
    assert viterbi(np.array([[.8, .3], [.59, .61], [.8, .3]])) == [0, 0, 0]


def test_onset_tolerance_includes_fifty_milliseconds():
    notes = [{"start_sec": .95}, {"start_sec": 1.051}]
    assert [item["start_sec"] for item in verify_onsets(notes, [1])] == [.95]


def test_bar_half_bar_decoder_slot_vote_prefers_dominant_chord():
    from app.services.harmony import quantize_events
    events = [ChordEvent(start_sec=0, end_sec=.2, symbol="F", confidence=.95, fingering_frets=[-1] * 6),
              ChordEvent(start_sec=.2, end_sec=2, symbol="Am", confidence=.8, fingering_frets=[-1] * 6)]
    result = quantize_events(events, [0, 2])
    assert [event.symbol for event in result] == ["Am"]


def test_section_best_fit_always_returns_low_coverage_loop():
    from app.services.arrangement import _best_fit
    result = _best_fit(["Am", "F", "C", "G", "Dm", "F", "C", "G"])
    assert result is not None
    assert len(result.symbols) in (2, 4, 8)
    assert result.starts


def test_arrangement_surfaces_low_confidence_playable_section():
    from app.services.arrangement import build_arrangement
    slots = ["Am", "F", "C", "G", "Dm", "Bb", "Eb", "Ab"]
    events = [SimpleNamespace(start_sec=i * 2, end_sec=(i + 1) * 2,
                              symbol=chord, confidence=.8) for i, chord in enumerate(slots)]
    rhythm = SimpleNamespace(bpm=120, meter=4, beats=list(np.arange(0, 16.1, .5)),
                             bars=list(np.arange(0, 16.1, 2)), pattern="D - D U - U D U",
                             pattern_confidence=0)
    result = build_arrangement(events, rhythm, "C major")
    assert result["progression"]
    assert result["low_confidence"]
    assert result["sections"]
    assert result["sections"][0]["low_confidence"]


def test_arrangement_keeps_supported_chord_omitted_by_repeat_vote():
    from app.services.arrangement import build_arrangement
    slots = ["Am", "F", "C", "G"] * 2 + ["Am", "F", "Bbm", "G"] + ["Am", "F", "C", "G"] * 2
    events = [SimpleNamespace(start_sec=i * 2, end_sec=(i + 1) * 2,
                              symbol=chord, confidence=.9) for i, chord in enumerate(slots)]
    rhythm = SimpleNamespace(bpm=120, meter=4, beats=list(np.arange(0, len(slots) * 2 + .1, .5)),
                             bars=list(np.arange(0, len(slots) * 2 + .1, 2)),
                             pattern="D - D U - U D U", pattern_confidence=.6)
    result = build_arrangement(events, rhythm, "A minor")
    suggested = next(section for section in result["sections"] if "Bbm" in section["progression"])
    index = result["sections"].index(suggested)
    assert suggested["low_confidence"]
    assert "Bbm" in suggested["progression"]
    assert result["section_occurrences"][index]
    assert result["section_ranges"][index][1] - result["section_ranges"][index][0] == 4


def test_strum_classifier_marks_x_and_rests():
    from app.services.rhythm import classify_strum_slots
    assert classify_strum_slots([1, 0, 1, 0], [.2, 0, .01, 0], meter=2) == ["D", "-", "x", "-"]


def test_evaluation_event_f_measure_and_manifest(tmp_path):
    import json
    from evaluation.metrics import event_f_measure
    from evaluation.dataset import load_manifest
    from evaluation.full_benchmark import chord_scores, note_f1
    audio = tmp_path / "take.wav"
    audio.write_bytes(b"local placeholder")
    manifest = tmp_path / "labels.json"
    manifest.write_text(json.dumps({"songs": [{"id": "take", "audio": "take.wav",
        "beats": [1, 2], "downbeats": [1], "meter": 4}]}), encoding="utf-8")
    assert len(load_manifest(manifest)) == 1
    assert event_f_measure([1.02, 2.4], [1, 2]) == .5
    chord = SimpleNamespace(start_sec=0, end_sec=2, symbol="Am")
    assert chord_scores([chord], [{"start": 0, "end": 2, "symbol": "Am"}])["root_quality_accuracy"] == 1
    assert note_f1([{"start_sec": 1, "midi": 60}], [{"time": 1.02, "midi": 60}]) == 1
    smoke_manifest = tmp_path / "smoke.json"
    smoke_manifest.write_text(json.dumps({"songs": [{"id": "take", "audio": "take.wav"}]}), encoding="utf-8")
    assert len(load_manifest(smoke_manifest, require_labels=False)) == 1


def test_full_evaluator_scores_available_labels(tmp_path, monkeypatch):
    from types import SimpleNamespace
    import evaluation.full_benchmark as full
    audio = tmp_path / "input.wav"
    audio.write_bytes(b"placeholder")
    monkeypatch.setattr(full, "normalize_to_wav", lambda *args: args[1])
    monkeypatch.setattr(full, "separate_stems", lambda *args: {"other": audio})
    chord = SimpleNamespace(start_sec=0, end_sec=2, symbol="Am")
    rhythm = SimpleNamespace(beats=[.5, 1.0], bars=[0, 2], bpm=120, meter=4)
    arrangement = {"capo": 0, "progression": [{"chord": "Am"}]}
    monkeypatch.setattr(full, "analyze_stems", lambda *args: (2, rhythm, 0, "A minor", [chord], arrangement, ""))
    result = full.evaluate_song({"id": "test", "audio_path": audio, "beats": [.5, 1.0],
        "downbeats": [0], "meter": 4, "chords": [{"start": 0, "end": 2, "symbol": "Am"}],
        "loop": ["Am"]})
    assert result["beat_f_measure"] == 1
    assert result["downbeat_f_measure"] == 1
    assert result["meter_accuracy"] == 1
    assert result["root_quality_accuracy"] == 1
    assert result["loop_match"]


def test_two_beat_chorus_survives_noisy_verse_and_one_bad_change():
    from app.services.arrangement import build_arrangement
    chorus = ["G#m", "E", "B", "F#"]
    changes = ["G#m", "G#m", "E", "D#m"] * 4 + chorus * 2 + ["G#m7", "E", "B", "D#m"] + chorus
    beats = [i * .75 for i in range(len(changes) * 2 + 1)]
    rhythm = SimpleNamespace(bpm=80, meter=4, beats=beats, bars=beats[::4],
                             pattern="D - D U - U D U", pattern_confidence=0)
    events = [SimpleNamespace(start_sec=beats[i * 2], end_sec=beats[i * 2 + 2],
                              symbol=symbol, confidence=.9) for i, symbol in enumerate(changes)]
    result = build_arrangement(events, rhythm, "G# minor")
    assert result["beats_per_change"] == 2
    assert [item["chord"] for item in result["progression"]] == chorus
    assert [item["shape"] for item in result["progression"]] == ["Em", "C", "G", "D"]
    assert result["capo"] == 4
