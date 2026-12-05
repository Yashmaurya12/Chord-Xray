import numpy as np

from app.schemas.track import ChordEvent, StemUrls
from app.services.confidence import calibrate_confidence, fit_isotonic_calibration
from app.services.fretboard import GUITAR_TUNINGS, get_candidates, solve_fretboard_viterbi
from app.services.guitar_tabs import detect_bass_strings, detect_guitar_tuning
from app.services.harmony import _crema_symbol_parts, _ensemble_neural_scores, verify_chord_events
from app.services.neural_chords import CREMA_LABELS, crema_posteriors, neural_posteriors
from app.services import rhythm, separator


def test_beat_this_missing_package_falls_back(monkeypatch):
    def unavailable(*_args):
        raise ImportError("optional beat tracker is not installed")

    monkeypatch.setattr(rhythm, "_beat_this", unavailable)
    assert rhythm._track_with_beat_this(np.zeros(1024, dtype=np.float32)) is None


def test_downbeat_spacing_detects_three_four():
    beats = np.arange(18, dtype=float) * .5
    meter, phase = rhythm._meter_from_downbeats(beats, beats[::3], np.ones(100), np.arange(18))
    assert (meter, phase) == (3, 0)


def test_clear_attack_phase_corrects_beat_this_downbeat_offset():
    beats = np.arange(16, dtype=float) * .5
    audio = np.zeros(round(8 * rhythm.SR), dtype=np.float32)
    for beat_index, beat in enumerate(beats):
        start = round(beat * rhythm.SR)
        amplitude = .8 if beat_index % 4 == 0 else .2
        audio[start:start + 600] = amplitude
    assert rhythm._accent_phase(beats, audio, 4) == 0


def test_chord_verification_adds_residual_and_keeps_alternatives():
    chord = ChordEvent(start_sec=0, end_sec=2, symbol="C", fingering_frets=[-1, 3, 2, 0, 1, 0],
                       confidence=.8, alternatives=["Am", "F", "G"])
    observed = np.zeros((1, 12), dtype=float)
    observed[0, [0, 4, 7]] = [1, .8, .7]
    good = verify_chord_events([chord], observed, [0, 2], threshold=.6)[0]
    assert good.raw_confidence == .8
    assert good.verification_residual < .2
    assert good.low_confidence is False
    assert good.alternatives == ["Am", "F", "G"]

    observed[0] = 0
    observed[0, [2, 6, 9]] = [1, .8, .7]
    weak = verify_chord_events([chord], observed, [0, 2], threshold=.6)[0]
    assert weak.low_confidence is True


def test_isotonic_confidence_calibration_is_monotonic():
    curve = fit_isotonic_calibration([(.1, False), (.2, True), (.6, False), (.8, True)])
    calibrated = [calibrate_confidence(value, curve) for value in (0, .2, .6, 1)]
    assert calibrated == sorted(calibrated)


def test_unconfigured_neural_model_is_a_safe_noop(tmp_path):
    assert neural_posteriors(np.zeros((4, 12)), tmp_path / "model.onnx", tmp_path / "labels.json") is None


def test_primary_analysis_backends_default_to_beat_this_and_onnx():
    from app.config import settings
    assert settings.beat_tracker == "beat_this"
    assert settings.neural_chord_model.name == "crema_chords.onnx"
    assert settings.neural_chord_weight == 1.0


def test_crema_vocabulary_and_symbol_mapping():
    assert len(CREMA_LABELS) == 170
    assert CREMA_LABELS == tuple(sorted(CREMA_LABELS[:-2])) + ("N", "X")
    assert _crema_symbol_parts("C:maj") == (0, "")
    assert _crema_symbol_parts("A:min7") == (9, "m7")
    assert _crema_symbol_parts("N") == ("N", None)


def test_onnx_posteriors_drive_chord_scores_at_default_weight(monkeypatch):
    from app.config import settings
    monkeypatch.setattr(settings, "neural_chord_weight", 1.0)
    labels = ["C:maj", "G:maj", "N", "X"]
    probabilities = np.asarray([[.02, .95, .02, .01]])
    candidates = [(0, "", {0, 4, 7}), (7, "", {7, 11, 2})]
    fused = _ensemble_neural_scores(np.asarray([[.99, .01]]), probabilities, labels,
                                    1., [0., 1.], candidates)
    assert int(np.argmax(fused[0])) == 1


def test_crema_inference_failure_returns_fallback(monkeypatch, tmp_path):
    def missing(*_args, **_kwargs):
        raise RuntimeError("test missing model")
    monkeypatch.setattr("app.services.neural_chords._ensure_crema_model", missing)
    assert crema_posteriors(np.zeros(44100, dtype=np.float32), 44100, tmp_path / "model.onnx") is None


def test_tuning_and_five_string_bass_detection():
    guitar = [{"midi": 38, "velocity": .9, "confidence": .9}] * 5
    bass = [{"midi": 23, "velocity": .8}] * 4
    assert detect_guitar_tuning(guitar) == "drop_d"
    assert detect_guitar_tuning([], override="dadgad") == "dadgad"
    assert detect_bass_strings(bass) == 5
    assert detect_bass_strings(bass, configured=4) == 4


def test_custom_tuning_and_hand_position_map_notes():
    assert (6, 0) in get_candidates(38, GUITAR_TUNINGS["drop_d"])
    raw = [{"start_sec": .1, "end_sec": .3, "midi": 38, "velocity": .8}]
    solved = solve_fretboard_viterbi(raw, tuning=GUITAR_TUNINGS["drop_d"])
    assert solved[0].string == 6 and solved[0].fret == 0


def test_six_stem_model_falls_back_to_htdemucs(monkeypatch, tmp_path):
    calls = []

    def run(_wav, _directory, model):
        calls.append(model)
        if model == "htdemucs_6s":
            raise RuntimeError("optional model weights are missing")
        return {name: tmp_path / (name + ".mp3") for name in separator.STEM_NAMES}

    monkeypatch.setattr(separator, "_run_demucs", run)
    monkeypatch.setattr(separator.settings, "demucs_model", "htdemucs_6s")
    result = separator._demucs_adapter(tmp_path / "source.wav", tmp_path)
    assert calls == ["htdemucs_6s", "htdemucs"]
    assert set(result) == set(separator.STEM_NAMES)


def test_stem_urls_keep_legacy_fields_and_allow_optional_stems():
    stems = StemUrls(vocals="v", guitar="g", bass="b", drums="d", other="o", piano="p")
    assert stems.other == "o" and stems.piano == "p"
