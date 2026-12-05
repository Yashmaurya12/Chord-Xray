"""Orchestration for the cached music-analysis stages."""
import logging
import time

import librosa
import numpy as np

from app.config import settings
from app.services.arrangement import build_arrangement
from app.services.arrangement_review import review_arrangement
from app.services.harmony import decode_harmony, verify_chord_events
from app.services.confidence import load_calibration
from app.services.rhythm import HOP, SR, estimate_reference_cents, track_rhythm

logger = logging.getLogger(__name__)


def _stage_done(name, started):
    logger.info("analysis_stage_complete stage=%s duration_seconds=%.3f", name,
                time.perf_counter() - started)


def analyze_stems(stems, vocabulary="standard", review_url="", review_token=""):
    def load(name):
        return librosa.load(str(stems[name]), sr=SR, mono=True)[0]
    guitar, bass, drums = load("guitar" if "guitar" in stems else "other"), load("bass"), load("drums")
    duration = round(len(guitar) / SR, 3)
    if duration <= .05:
        raise ValueError("Track audio is too short to analyze")
    started = time.perf_counter()
    rhythm = track_rhythm(drums, guitar, duration)
    _stage_done("beats_downbeats", started)
    cents = estimate_reference_cents(guitar)
    started = time.perf_counter()
    key, chords = decode_harmony(guitar, bass, rhythm.beats, duration, cents, vocabulary,
                                 bars=rhythm.bars, meter=rhythm.meter)
    _stage_done("chords", started)
    chroma = librosa.feature.chroma_cqt(y=guitar, sr=SR, hop_length=HOP, tuning=cents / 100).T
    energy = librosa.feature.rms(y=guitar, hop_length=HOP)[0]
    bar_chroma = np.asarray([chroma[max(0, int(a * SR / HOP)):max(1, int(b * SR / HOP))].mean(axis=0)
                             for a, b in zip(rhythm.bars, rhythm.bars[1:])])
    bar_energy = np.asarray([energy[max(0, int(a * SR / HOP)):max(1, int(b * SR / HOP))].mean()
                             for a, b in zip(rhythm.bars, rhythm.bars[1:])])
    chords = verify_chord_events(
        chords, bar_chroma, rhythm.bars, enabled=settings.verify_chords,
        threshold=settings.chord_residual_threshold,
        calibration=load_calibration(settings.confidence_calibration),
    )
    started = time.perf_counter()
    arrangement = review_arrangement(build_arrangement(chords, rhythm, key, bar_chroma, bar_energy), review_url, review_token)
    _stage_done("arrangement", started)
    # E-flat or Drop D cannot be identified from reference pitch alone.
    notes = "Reference pitch estimated from the guitar stem. String tuning is unverified."
    return duration, rhythm, cents, key, chords, arrangement, notes
