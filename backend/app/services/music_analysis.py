"""Orchestration for the cached music-analysis stages."""
import logging
import time

import librosa
import numpy as np

from app.config import settings
from app.services.arrangement import build_arrangement
from app.services.arrangement_review import review_arrangement
from app.services.harmony import decode_harmony, estimate_chord_key, keys_share_scale, verify_chord_events
from app.services.confidence import load_calibration
from app.services.feature_bundle import build_feature_bundle, load_feature_bundle
from app.services.rhythm import HOP, SR, estimate_reference_cents, track_rhythm

logger = logging.getLogger(__name__)


def _stage_done(name, started):
    logger.info("analysis_stage_complete stage=%s duration_seconds=%.3f", name,
                time.perf_counter() - started)


def analyze_stems(stems, vocabulary="standard", review_url="", review_token="",
                  source_audio_path=None, grid_override=None, audio_hash=None, feature_bundle_out=None):
    def load(name):
        return librosa.load(str(stems[name]), sr=SR, mono=True)[0]
    guitar_name = "guitar" if "guitar" in stems else "other"
    guitar_stem_path = stems[guitar_name]
    guitar, bass, drums = load(guitar_name), load("bass"), load("drums")
    model_audio = (librosa.load(str(source_audio_path), sr=SR, mono=True)[0]
                   if source_audio_path is not None else None)
    duration = round(len(guitar) / SR, 3)
    if duration <= .05:
        raise ValueError("Track audio is too short to analyze")
    started = time.perf_counter()
    cached_features = None
    if audio_hash and grid_override is not None:
        cached_features = load_feature_bundle(settings.cache_dir / audio_hash, audio_hash, grid_override,
                                               guitar_stem_path)
    onset_features = None
    if cached_features:
        onsets = cached_features.get("guitarOnsets", {})
        if (isinstance(onsets, dict) and isinstance(onsets.get("timesSec"), list)
                and isinstance(onsets.get("strengths"), list)
                and len(onsets["timesSec"]) == len(onsets["strengths"])):
            onset_features = (onsets["timesSec"], onsets["strengths"])
    rhythm = track_rhythm(drums, guitar, duration, grid_override=grid_override,
                          guitar_onset_features=onset_features)
    _stage_done("beats_downbeats", started)
    if audio_hash and cached_features is None:
        cached_features = load_feature_bundle(settings.cache_dir / audio_hash, audio_hash, rhythm, guitar_stem_path)
    cents = estimate_reference_cents(guitar)
    started = time.perf_counter()
    key, chords = decode_harmony(guitar, bass, rhythm.beats, duration, cents, vocabulary,
                                 bars=rhythm.bars, meter=rhythm.meter, neural_audio=model_audio)
    _stage_done("chords", started)
    bar_count = max(0, len(rhythm.bars) - 1)
    bar_chroma = bar_energy = None
    cached_features_valid = False
    if cached_features:
        try:
            candidate_chroma = np.asarray(cached_features["barChroma"], dtype=float)
            candidate_energy = np.asarray(cached_features["barEnergy"]["values"], dtype=float)
            if (candidate_chroma.shape == (bar_count, 12) and candidate_energy.shape == (bar_count,)
                    and np.isfinite(candidate_chroma).all() and np.isfinite(candidate_energy).all()):
                bar_chroma, bar_energy = candidate_chroma, candidate_energy
                cached_features_valid = True
        except (KeyError, TypeError, ValueError):
            pass
    frame_chroma = frame_energy = None
    if bar_chroma is None or bar_energy is None:
        frame_chroma = librosa.feature.chroma_cqt(y=guitar, sr=SR, hop_length=HOP, tuning=cents / 100).T
        frame_energy = librosa.feature.rms(y=guitar, hop_length=HOP)[0]
        bar_chroma = np.asarray([frame_chroma[max(0, int(a * SR / HOP)):max(1, int(b * SR / HOP))].mean(axis=0)
                                 for a, b in zip(rhythm.bars, rhythm.bars[1:])])
        bar_energy = np.asarray([frame_energy[max(0, int(a * SR / HOP)):max(1, int(b * SR / HOP))].mean()
                                 for a, b in zip(rhythm.bars, rhythm.bars[1:])])
    if audio_hash and feature_bundle_out is not None:
        bundle = cached_features if cached_features_valid else None
        if bundle is None:
            if frame_chroma is None:
                frame_chroma = librosa.feature.chroma_cqt(y=guitar, sr=SR, hop_length=HOP, tuning=cents / 100).T
            if frame_energy is None:
                frame_energy = librosa.feature.rms(y=guitar, hop_length=HOP)[0]
            bundle = build_feature_bundle(audio_hash, rhythm, duration, frame_chroma, frame_energy, guitar_stem_path)
        if feature_bundle_out is not None:
            feature_bundle_out.update(bundle)
    chords = verify_chord_events(
        chords, bar_chroma, rhythm.bars, enabled=settings.verify_chords,
        threshold=settings.chord_residual_threshold,
        calibration=load_calibration(settings.confidence_calibration),
    )
    chord_key, chord_key_fit, chord_key_margin = estimate_chord_key(chords)
    selected_key = key
    key_source = "chroma"
    if chord_key and keys_share_scale(key, chord_key):
        key_source = "chroma+chords"
    elif chord_key and chord_key_fit >= .8 and chord_key_margin >= .05:
        selected_key = chord_key
        key_source = "chords"
    started = time.perf_counter()
    arrangement = review_arrangement(
        build_arrangement(chords, rhythm, selected_key, bar_chroma, bar_energy), review_url, review_token)
    _stage_done("arrangement", started)
    key_details = {"chroma_key": key, "chord_key": chord_key,
                   "key_source": key_source, "chord_key_fit": round(chord_key_fit, 3),
                   "chord_key_margin": round(chord_key_margin, 3)}
    return duration, rhythm, cents, selected_key, chords, arrangement, key_details
