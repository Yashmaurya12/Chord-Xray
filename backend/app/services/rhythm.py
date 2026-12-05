"""Rhythm grid, reference pitch, and observed strum timing."""
from dataclasses import dataclass
from functools import lru_cache
import logging

import librosa
import numpy as np

from app.config import select_device, settings

HOP = 512
SR = 22050
logger = logging.getLogger(__name__)


@dataclass
class Rhythm:
    bpm: float
    beats: list[float]
    bars: list[float]
    meter: int
    onsets: list[float]
    pattern: str
    pattern_confidence: float
    slot_strengths: list[float] | None = None
    slot_chroma: list[float] | None = None
    tracker: str = "librosa"
    onset_strengths: list[float] | None = None


@lru_cache(maxsize=2)
def _beat_this(checkpoint: str, device: str, dbn: bool):
    """Load the optional Beat This! model once per process."""
    from beat_this.inference import Audio2Beats
    return Audio2Beats(checkpoint_path=checkpoint, device=device, dbn=dbn)


def _track_with_beat_this(audio: np.ndarray):
    try:
        device = select_device() if settings.device == "auto" else settings.device
        model = _beat_this(settings.beat_this_checkpoint, device, settings.beat_this_dbn)
        # Beat This! returns (beat times, downbeat times), both in seconds.
        beats, downbeats = model(np.asarray(audio, dtype=np.float32), SR)
        beats = np.asarray(beats, dtype=float).reshape(-1)
        downbeats = np.asarray(downbeats, dtype=float).reshape(-1)
        if len(beats) < 4 or not len(downbeats):
            raise ValueError("Beat This! returned too few beat or downbeat events")
        beats = np.unique(beats[np.isfinite(beats) & (beats >= 0)])
        downbeats = np.unique(downbeats[np.isfinite(downbeats) & (downbeats >= 0)])
        if len(beats) < 4 or not len(downbeats):
            raise ValueError("Beat This! returned invalid beat or downbeat events")
        return beats, downbeats
    except Exception as exc:
        logger.warning("beat_tracker_fallback requested=beat_this fallback=librosa reason=%s", exc)
        return None


def _meter_from_downbeats(beats: np.ndarray, downbeats: np.ndarray, accents: np.ndarray,
                          beat_frames: np.ndarray) -> tuple[int, int]:
    """Infer 3/4 or 4/4 from downbeat spacing; use accents when evidence is sparse."""
    beat_indexes = np.asarray([int(np.argmin(np.abs(beats - time))) for time in downbeats])
    spacings = np.diff(beat_indexes)
    spacings = spacings[(spacings >= 2) & (spacings <= 5)]
    if len(spacings) >= 2:
        counts = {meter: int(np.count_nonzero(spacings == meter)) for meter in (3, 4)}
        if counts[3] != counts[4]:
            meter = 3 if counts[3] > counts[4] else 4
            phases = beat_indexes % meter
            phase_counts = np.bincount(phases, minlength=meter)
            return meter, int(np.argmax(phase_counts))
    scores = []
    for candidate in (3, 4):
        values = accents[np.minimum(beat_frames, len(accents) - 1)]
        for phase in range(candidate):
            down = values[phase::candidate]
            if len(down) >= 4:
                score = (down.mean() - values.mean()) / max(.01, values.std())
                scores.append((score + (.12 if candidate == 4 else 0), candidate, phase))
    _, meter, phase = max(scores, default=(0.0, 4, 0))
    return meter, phase


def _accent_phase(beats: np.ndarray, audio: np.ndarray, meter: int) -> int | None:
    """Resolve a one-beat downbeat phase error using clear low-frequency attacks."""
    if len(beats) < meter * 3:
        return None
    intervals = np.diff(beats)
    intervals = intervals[(intervals > .2) & (intervals < 1.5)]
    if not len(intervals):
        return None
    window = max(1, round(min(.09, float(np.median(intervals)) * .2) * SR))
    levels = np.zeros(len(beats), dtype=float)
    for index, start in enumerate(beats):
        first = max(0, round(float(start) * SR))
        chunk = audio[first:min(len(audio), first + window)]
        if len(chunk):
            levels[index] = float(np.sqrt(np.mean(np.square(chunk))))
    means = np.asarray([levels[phase::meter].mean() for phase in range(meter)])
    ordered = np.sort(means)
    if ordered[-1] <= 1e-6 or (ordered[-1] - ordered[-2]) / ordered[-1] < .2:
        return None
    return int(np.argmax(means))


def estimate_reference_cents(guitar: np.ndarray) -> float:
    if not np.any(guitar):
        return 0.0
    with np.errstate(all="ignore"):
        tuning = librosa.estimate_tuning(y=guitar, sr=SR)
    return round(float(tuning) * 100, 1) if np.isfinite(tuning) else 0.0


def detect_onsets(audio: np.ndarray) -> np.ndarray:
    return detect_onsets_with_strength(audio)[0]


def detect_onsets_with_strength(audio: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    envelope = librosa.onset.onset_strength(y=audio, sr=SR, hop_length=HOP)
    frames = librosa.onset.onset_detect(onset_envelope=envelope, sr=SR, hop_length=HOP)
    times = librosa.frames_to_time(frames, sr=SR, hop_length=HOP)
    values = envelope[np.minimum(frames, max(0, len(envelope) - 1))] if len(envelope) else np.zeros(len(frames))
    return times, np.asarray(values, dtype=float)


def classify_strum_slots(strengths, chroma_strength, meter=4):
    threshold = max(.15, float(np.max(strengths, initial=0)) * .35)
    return ["-" if strength < threshold else "x" if chroma_strength[index] < .08
            else "D" if index % 2 == 0 else "U"
            for index, strength in enumerate(strengths[:2 * meter])]


def track_rhythm(drums: np.ndarray, guitar: np.ndarray, duration: float,
                 tracker_name: str | None = None, grid_override: dict | None = None,
                 guitar_onset_features: tuple[list[float], list[float]] | None = None) -> Rhythm:
    percussion = drums if np.max(np.abs(drums), initial=0) > 1e-4 else guitar
    strength = librosa.onset.onset_strength(y=percussion, sr=SR, hop_length=HOP)
    requested_tracker = (tracker_name or settings.beat_tracker).lower()
    selected_tracker = "manual" if grid_override is not None else "librosa"
    if grid_override is not None:
        beats = np.asarray(grid_override["beats"], dtype=float)
        meter = int(grid_override["meter"])
        intervals = np.diff(beats)
        intervals = intervals[(intervals > 0.2) & (intervals < 1.5)]
        bpm = 60 / float(np.median(intervals)) if len(intervals) else 120.0
        bars = list(grid_override["bars"])
    else:
        beat_this_result = _track_with_beat_this(percussion) if requested_tracker == "beat_this" else None
        if requested_tracker not in ("librosa", "beat_this"):
            logger.warning("beat_tracker_unavailable requested=%s fallback=librosa", requested_tracker)
        if beat_this_result is not None:
            beats, downbeats = beat_this_result
            intervals = np.diff(beats)
            intervals = intervals[(intervals > 0.2) & (intervals < 1.5)]
            bpm = 60 / float(np.median(intervals)) if len(intervals) else 120.0
            beat_frames = librosa.time_to_frames(beats, sr=SR, hop_length=HOP)
            meter, phase = _meter_from_downbeats(beats, downbeats, strength, beat_frames)
            acoustic_phase = _accent_phase(beats, percussion, meter)
            if acoustic_phase is not None:
                phase = acoustic_phase
            starts = beats[phase::meter]
            selected_tracker = "beat_this"
        else:
            tempo, frames = librosa.beat.beat_track(onset_envelope=strength, sr=SR, hop_length=HOP)
            bpm = float(np.atleast_1d(tempo)[0])
            if bpm <= 0 or len(frames) < 4:
                bpm = 120.0
                beats = np.arange(0, duration, 60 / bpm)
                meter, phase = 4, 0
            else:
                beats = librosa.frames_to_time(frames, sr=SR, hop_length=HOP)
                accents = strength[np.minimum(frames, len(strength) - 1)]
                # Preserve the previous uncertain-meter fallback until a labeled evaluation supports another choice.
                down_scores = []
                for meter_candidate in (3, 4):
                    for phase_candidate in range(meter_candidate):
                        down = accents[phase_candidate::meter_candidate]
                        if len(down) >= 4:
                            score = (down.mean() - accents.mean()) / max(.01, accents.std())
                            down_scores.append((score + (.12 if meter_candidate == 4 else 0), meter_candidate, phase_candidate))
                score, meter, phase = max(down_scores, default=(0.0, 4, 0))
                if score < .3:
                    meter, phase = 4, 0
            starts = beats[phase::meter]
        bars = sorted({0.0, *[round(float(t), 3) for t in starts if 0.025 < t < duration - 0.025], round(duration, 3)})
    if guitar_onset_features is None:
        guitar_onsets, guitar_onset_strengths = detect_onsets_with_strength(guitar)
    else:
        guitar_onsets = np.asarray(guitar_onset_features[0], dtype=float)
        guitar_onset_strengths = np.asarray(guitar_onset_features[1], dtype=float)
        if len(guitar_onsets) != len(guitar_onset_strengths):
            raise ValueError("Cached guitar onset times and strengths must have matching lengths")
    drum_onsets = detect_onsets(percussion)
    patterns = []
    slot_observations = []
    chroma = librosa.feature.chroma_cqt(y=guitar, sr=SR, hop_length=HOP)
    typical_bar = meter * 60 / bpm
    for start, end in zip(bars, bars[1:]):
        if not 0.7 * typical_bar <= end - start <= 1.3 * typical_bar:
            continue
        width = (end - start) / (2 * meter)
        hits = set()
        strengths = np.zeros(2 * meter, dtype=float)
        chroma_strength = np.zeros(2 * meter, dtype=float)
        for time in guitar_onsets[(guitar_onsets >= start - width * .35) & (guitar_onsets < end - width * .35)]:
            slot = round((time - start) / width)
            if 0 <= slot < 2 * meter and abs(time - start - slot * width) <= width * .35:
                hits.add(slot)
                frame = min(chroma.shape[1] - 1, max(0, int(time * SR / HOP)))
                strengths[slot] += 1
                chroma_strength[slot] = max(chroma_strength[slot], float(np.linalg.norm(chroma[:, frame])))
        if not hits:
            continue
        # Drum attacks only break ties between guitar-derived patterns.
        agreement = sum(np.any(np.abs(drum_onsets - (start + slot * width)) < .07) for slot in hits)
        patterns.append((tuple(sorted(hits)), agreement))
        slot_observations.append((strengths, chroma_strength))
    counts: dict[tuple, tuple[int, int]] = {}
    for pattern, agreement in patterns:
        count, support = counts.get(pattern, (0, 0))
        counts[pattern] = count + 1, support + agreement
    winner = max(counts, key=counts.get) if counts else ()
    confidence = counts[winner][0] / len(patterns) if winner and len(patterns) >= 3 else 0.0
    if confidence >= .4:
        pattern = " ".join(("D" if slot % 2 == 0 else "U") if slot in winner else "-" for slot in range(meter * 2))
    else:
        pattern = "D - D U - U D U" if meter == 4 else ("D - D U - U" if meter == 3 else " ".join(["D", "-"] * meter))
    if slot_observations:
        strengths = np.mean([item[0] for item in slot_observations], axis=0)
        chroma_strength = np.mean([item[1] for item in slot_observations], axis=0)
        classified = classify_strum_slots(strengths, chroma_strength, meter)
        if confidence >= .4:
            pattern = " ".join(classified)
    else:
        strengths = np.zeros(2 * meter)
        chroma_strength = np.zeros(2 * meter)
    return Rhythm(round(bpm, 1), np.asarray(beats).round(3).tolist(), bars, meter,
                  guitar_onsets.round(4).tolist(), pattern, round(confidence, 3),
                  strengths.tolist(), chroma_strength.tolist(), selected_tracker,
                  np.round(guitar_onset_strengths, 6).tolist())
