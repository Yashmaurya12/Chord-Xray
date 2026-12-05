from evaluation.metrics import chord_root_agreement, key_accuracy_category
from app.schemas.track import ChordEvent
from app.services.harmony import estimate_chord_key, keys_share_scale


def test_chord_set_agreement_ignores_extension_and_enharmonic_spelling():
    result = chord_root_agreement(["C#maj7", "Fm", "Ab"], ["Db", "Fm", "Eb"])
    assert result["root_precision"] == 2 / 3
    assert result["root_recall"] == 2 / 3


def test_key_accuracy_categories_include_common_near_matches():
    assert key_accuracy_category("B major", ["G# minor", "B major"]) == "exact"
    assert key_accuracy_category("G# minor", ["B major"]) == "relative"
    assert key_accuracy_category("A minor", ["A major"]) == "parallel"
    assert key_accuracy_category("D major", ["Db major"]) == "semitone_off"
    assert key_accuracy_category("Bb major", ["Eb major"]) == "other"


def test_chord_key_estimator_weights_duration_and_reports_relative_scale():
    events = [
        ChordEvent(start_sec=0, end_sec=8, symbol="F#m", fingering_frets=[-1] * 6, confidence=.9),
        ChordEvent(start_sec=8, end_sec=14, symbol="A", fingering_frets=[-1] * 6, confidence=.9),
        ChordEvent(start_sec=14, end_sec=19, symbol="D", fingering_frets=[-1] * 6, confidence=.9),
        ChordEvent(start_sec=19, end_sec=24, symbol="E", fingering_frets=[-1] * 6, confidence=.9),
    ]
    key, fit, margin = estimate_chord_key(events)
    assert key in {"F# minor", "A major"}
    assert fit > .9
    assert margin >= 0
    assert keys_share_scale("A major", "F# minor")
    assert not keys_share_scale("F minor", "Bb minor")
