"""Rhythm grid, reference pitch, and observed strum timing."""
from dataclasses import dataclass

import librosa
import numpy as np

HOP = 512
SR = 22050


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


def estimate_reference_cents(guitar: np.ndarray) -> float:
    if not np.any(guitar):
        return 0.0
    with np.errstate(all="ignore"):
        tuning = librosa.estimate_tuning(y=guitar, sr=SR)
    return round(float(tuning) * 100, 1) if np.isfinite(tuning) else 0.0


def detect_onsets(audio: np.ndarray) -> np.ndarray:
    envelope = librosa.onset.onset_strength(y=audio, sr=SR, hop_length=HOP)
    frames = librosa.onset.onset_detect(onset_envelope=envelope, sr=SR, hop_length=HOP)
    return librosa.frames_to_time(frames, sr=SR, hop_length=HOP)


def classify_strum_slots(strengths, chroma_strength, meter=4):
    threshold = max(.15, float(np.max(strengths, initial=0)) * .35)
    return ["-" if strength < threshold else "x" if chroma_strength[index] < .08
            else "D" if index % 2 == 0 else "U"
            for index, strength in enumerate(strengths[:2 * meter])]


def track_rhythm(drums: np.ndarray, guitar: np.ndarray, duration: float) -> Rhythm:
    percussion = drums if np.max(np.abs(drums), initial=0) > 1e-4 else guitar
    strength = librosa.onset.onset_strength(y=percussion, sr=SR, hop_length=HOP)
    tempo, frames = librosa.beat.beat_track(onset_envelope=strength, sr=SR, hop_length=HOP)
    bpm = float(np.atleast_1d(tempo)[0])
    if bpm <= 0 or len(frames) < 4:
        bpm = 120.0
        beats = np.arange(0, duration, 60 / bpm)
        meter, phase = 4, 0
    else:
        beats = librosa.frames_to_time(frames, sr=SR, hop_length=HOP)
        accents = strength[np.minimum(frames, len(strength) - 1)]
        scores = []
        for meter_candidate in (3, 4):
            for phase_candidate in range(meter_candidate):
                down = accents[phase_candidate::meter_candidate]
                if len(down) < 4:
                    continue
                score = (down.mean() - accents.mean()) / max(0.01, accents.std())
                scores.append((score + (0.12 if meter_candidate == 4 else 0), meter_candidate, phase_candidate))
        score, meter, phase = max(scores, default=(0.0, 4, 0))
        if score < 0.3:
            meter, phase = 4, 0
    starts = beats[phase::meter]
    bars = sorted({0.0, *[round(float(t), 3) for t in starts if 0.025 < t < duration - 0.025], round(duration, 3)})
    guitar_onsets = detect_onsets(guitar)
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
    return Rhythm(round(bpm, 1), beats.round(3).tolist(), bars, meter,
                  guitar_onsets.round(4).tolist(), pattern, round(confidence, 3),
                  strengths.tolist(), chroma_strength.tolist())
