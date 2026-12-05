from pathlib import Path
from typing import Dict, List, Tuple

import librosa
import numpy as np

from app.schemas.track import ChordEvent

PITCH_CLASSES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

# Core chord templates used for audio chord detection (clean, musically important chords)
DETECTION_QUALITIES: Dict[str, List[int]] = {
    "": [0, 4, 7],           # Major triad
    "m": [0, 3, 7],          # Minor triad
    "7": [0, 4, 7, 10],      # Dominant 7th
    "m7": [0, 3, 7, 10],     # Minor 7th
    "maj7": [0, 4, 7, 11],
    "sus2": [0, 2, 7],
    "sus4": [0, 5, 7],   # Major 7th
}

# Bias slightly toward clean triads over 7ths unless the 7th is strongly present
QUALITY_PRIOR: Dict[str, float] = {
    "": 1.0,
    "m": 1.0,
    "7": 0.92,
    "m7": 0.92,
    "maj7": 0.90,
}

# Common open/barre guitar voicings [low_E, A, D, G, B, high_e], -1 = muted
COMMON_VOICINGS: Dict[str, List[int]] = {
    "A": [-1, 0, 2, 2, 2, 0],
    "C": [-1, 3, 2, 0, 1, 0],
    "D": [-1, -1, 0, 2, 3, 2],
    "E": [0, 2, 2, 1, 0, 0],
    "G": [3, 2, 0, 0, 0, 3],
    "Am": [-1, 0, 2, 2, 1, 0],
    "Bm": [-1, 2, 0, 4, 3, 2],
    "Cm": [-1, 3, 1, 0, 1, -1],
    "Dm": [-1, -1, 0, 2, 3, 1],
    "Em": [0, 2, 2, 0, 0, 0],
    "A7": [-1, 0, 2, 0, 2, 0],
    "B7": [-1, 2, 1, 2, 0, 2],
    "C7": [-1, 3, 2, 3, 1, 0],
    "D7": [-1, -1, 0, 2, 1, 2],
    "E7": [0, 2, 0, 1, 0, 0],
    "G7": [3, 2, 0, 0, 0, 1],
    "Am7": [-1, 0, 2, 0, 1, 0],
    "Bm7": [-1, 2, 0, 2, 0, 2],
    "C#m7": [-1, 4, 6, 6, 0, 0],
    "Dm7": [-1, -1, 0, 2, 1, 1],
    "Em7": [0, 2, 0, 0, 0, 0],
    "F#m7": [2, -1, 2, 2, 2, 0],
    "Amaj7": [-1, 0, 2, 1, 2, 0],
    "Cmaj7": [-1, 3, 2, 0, 0, 0],
    "Dmaj7": [-1, -1, 0, 2, 2, 2],
    "Emaj7": [0, 2, 1, 1, 0, 0],
    "Fmaj7": [-1, -1, 3, 2, 1, 0],
    "Gmaj7": [3, 2, 0, 0, 0, 2],
    "Asus2": [-1, 0, 2, 2, 0, 0],
    "Csus2": [-1, 3, 0, 0, 3, 3],
    "Dsus2": [-1, -1, 0, 2, 3, 0],
    "Esus2": [0, 2, 4, 4, 0, 0],
    "Gsus2": [3, 0, 0, 0, 3, 3],
    "Asus4": [-1, 0, 2, 2, 3, 0],
    "Csus4": [-1, 3, 3, 0, 1, 1],
    "Dsus4": [-1, -1, 0, 2, 3, 3],
    "Esus4": [0, 2, 2, 2, 0, 0],
    "Gsus4": [3, 3, 0, 0, 1, 3],
    "Aadd9": [-1, 0, 2, 4, 2, 0],
    "Cadd9": [-1, 3, 2, 0, 3, 3],
    "Dadd9": [-1, -1, 0, 2, 5, 2],
    "Eadd9": [0, 2, 4, 1, 0, 0],
    "Gadd9": [3, 2, 0, 2, 0, 3],
    "A6": [-1, 0, 2, 2, 2, 2],
    "C6": [-1, 3, 2, 2, 1, 0],
    "D6": [-1, -1, 0, 2, 0, 2],
    "E6": [0, 2, 2, 1, 2, 0],
    "G6": [3, 2, 0, 0, 0, 0],
    "Am6": [-1, 0, 2, 2, 1, 2],
    "Dm6": [-1, -1, 0, 2, 0, 1],
    "Em6": [0, 2, 2, 0, 2, 0],
    "Edim": [0, 1, 2, 0, -1, -1],
    "Adim7": [-1, 0, 1, 2, 1, 2],
    "Bdim7": [-1, 2, 0, 1, 0, 1],
    "Eaug": [0, 3, 2, 1, 1, 0],
    "E9": [0, 2, 0, 1, 0, 2],
    "Em9": [0, 2, 0, 0, 0, 2],
    "Emaj9": [0, 2, 1, 1, 0, 2],
    "Gmaj9": [3, 2, 0, 2, 0, 2],
    "E7sus4": [0, 2, 0, 2, 0, 0],
    "A7sus4": [-1, 0, 2, 0, 3, 0],
    "A5": [-1, 0, 2, 2, -1, -1],
    "D5": [-1, -1, 0, 2, 3, -1],
    "E5": [0, 2, 2, -1, -1, -1],
    "F": [1, 3, 3, 2, 1, 1],
    "Fm": [1, 3, 3, 1, 1, 1],
    "Gm": [3, 5, 5, 3, 3, 3],
    "B": [-1, 2, 4, 4, 4, 2],
}

GUITAR_OPEN_MIDI = [40, 45, 50, 55, 59, 64]


def _build_chord_templates() -> Tuple[List[str], np.ndarray, np.ndarray]:
    labels: List[str] = []
    vectors: List[np.ndarray] = []
    priors: List[float] = []
    for root_idx, root_name in enumerate(PITCH_CLASSES):
        for suffix, intervals in DETECTION_QUALITIES.items():
            vec = np.zeros(12, dtype=np.float32)
            for idx, interval in enumerate(intervals):
                weight = 1.0 if idx == 0 else (0.85 if idx in (1, 2) else 0.7)
                vec[(root_idx + interval) % 12] = weight
            norm = np.linalg.norm(vec)
            if norm > 0:
                vec /= norm
            labels.append(f"{root_name}{suffix}")
            vectors.append(vec)
            priors.append(QUALITY_PRIOR.get(suffix, 0.95))
    return labels, np.stack(vectors, axis=0), np.array(priors, dtype=np.float32)


def chord_to_fingering(symbol: str) -> List[int]:
    """Return a playable 6-string guitar voicing for a chord symbol."""
    if symbol == "N.C.":
        return [-1] * 6
    if symbol in COMMON_VOICINGS:
        return COMMON_VOICINGS[symbol]

    # Parse root and quality for movable E-shape / A-shape barre chords
    root_name = symbol[:2] if len(symbol) > 1 and symbol[1] == "#" else symbol[0]
    quality = symbol[len(root_name):]
    if root_name not in PITCH_CLASSES:
        return [-1, -1, -1, -1, -1, -1]

    root_pc = PITCH_CLASSES.index(root_name)
    # E-shape barre on 6th string (E=4)
    e_fret = (root_pc - 4) % 12
    # A-shape barre on 5th string (A=9)
    a_fret = (root_pc - 9) % 12

    if quality in {"sus2", "sus4"}:
        f = a_fret
        return [-1, f, f + 2, f + 2, f if quality == "sus2" else f + 3, f]

    if a_fret <= e_fret:
        f = a_fret
        if quality.startswith("m7"):
            return [-1, f, f + 2, f, f + 1, f]
        if quality == "m":
            return [-1, f, f + 2, f + 2, f + 1, f]
        if quality == "7":
            return [-1, f, f + 2, f, f + 2, f]
        if quality == "maj7":
            return [-1, f, f + 2, f + 1, f + 2, f]
        return [-1, f, f + 2, f + 2, f + 2, f]

    f = e_fret
    if quality.startswith("m7"):
        return [f, f + 2, f, f, f, f]
    if quality == "m":
        return [f, f + 2, f + 2, f, f, f]
    if quality == "7":
        return [f, f + 2, f, f + 1, f, f]
    if quality == "maj7":
        return [f, -1, f + 1, f + 1, f, -1]
    return [f, f + 2, f + 2, f + 1, f, f]


def suggest_capo(chords: List[ChordEvent]) -> int:
    """
    Estimate the best capo fret (0..7) by scoring how many chords transpose
    into easy open-position shapes (C, G, D, A, E, Am, Em, Dm).
    """
    if not chords:
        return 0
    easy_open = {"C", "G", "D", "A", "E", "Am", "Em", "Dm", "G7", "C7", "D7", "A7", "E7"}
    best_capo = 0
    best_score = -1.0

    for capo in range(0, 8):
        score = 0.0
        for ch in chords:
            dur = max(0.1, ch.end_sec - ch.start_sec)
            root_name = ch.symbol[:2] if len(ch.symbol) > 1 and ch.symbol[1] == "#" else ch.symbol[0]
            if root_name not in PITCH_CLASSES:
                continue
            quality = ch.symbol[len(root_name):]
            transposed_pc = (PITCH_CLASSES.index(root_name) - capo) % 12
            transposed_symbol = f"{PITCH_CLASSES[transposed_pc]}{quality}"
            if transposed_symbol in easy_open:
                score += dur * (1.15 if capo == 0 else 1.0)
        if score > best_score:
            best_score = score
            best_capo = capo
    return best_capo


def analyze_beats_and_chords(
    source_wav: Path,
    drums_mp3: Path,
    other_mp3: Path,
    bass_mp3: Path,
) -> Tuple[float, float, List[float], List[ChordEvent], int]:
    """
    Detect duration, BPM, beat grid, and beat-synchronous chord progression.
    Returns (duration_sec, bpm, beats, chords, suggested_capo).
    """
    drum_path = drums_mp3 if drums_mp3.exists() else source_wav
    y_drums, sr = librosa.load(str(drum_path), sr=22050, mono=True)
    duration_sec = float(librosa.get_duration(y=y_drums, sr=sr))

    tempo, beat_frames = librosa.beat.beat_track(y=y_drums, sr=sr, units="frames")
    bpm = float(np.atleast_1d(tempo)[0]) if tempo is not None else 120.0
    if bpm <= 0:
        bpm = 120.0
    beat_times = librosa.frames_to_time(beat_frames, sr=sr).tolist()
    beats = [round(float(t), 3) for t in beat_times]

    # Harmonic chroma from guitar/other + bass
    y_harm, sr_h = librosa.load(str(other_mp3 if other_mp3.exists() else source_wav), sr=22050, mono=True)
    if bass_mp3.exists():
        y_bass, _ = librosa.load(str(bass_mp3), sr=22050, mono=True)
        min_len = min(len(y_harm), len(y_bass))
        y_harm = y_harm[:min_len] + 0.65 * y_bass[:min_len]

    chroma = librosa.feature.chroma_cqt(y=y_harm, sr=sr_h, hop_length=512)
    labels, templates, priors = _build_chord_templates()

    if len(beat_frames) < 2:
        beat_frames = np.linspace(0, chroma.shape[1] - 1, max(2, int(duration_sec * 2)), dtype=int)
        beats = [round(float(t), 3) for t in librosa.frames_to_time(beat_frames, sr=sr_h).tolist()]

    times = [0.0, *(beat for beat in beats if 0 < beat < duration_sec), duration_sec]
    rms = librosa.feature.rms(y=y_harm, hop_length=512)[0]
    silence_threshold = max(1e-5, float(np.max(rms)) * 0.025)
    raw_chords: List[Tuple[float, float, str, float]] = []

    for start_sec, end_sec in zip(times, times[1:]):
        first = min(chroma.shape[1] - 1, int(start_sec * sr_h / 512))
        last = max(first + 1, int(end_sec * sr_h / 512))
        vec = np.median(chroma[:, first:last], axis=1)
        norm = np.linalg.norm(vec)
        if norm < 1e-6 or float(np.median(rms[first:last])) < silence_threshold:
            raw_chords.append((start_sec, end_sec, "N.C.", 1.0))
            continue
        sims = (templates @ (vec / norm)) * priors
        best_idx = int(np.argmax(sims))
        confidence = float(np.clip(sims[best_idx], 0.0, 1.0))
        raw_chords.append((start_sec, end_sec, labels[best_idx], confidence))

    # Merge consecutive identical chords, then absorb short (< 1.1s) transient blips
    merged: List[ChordEvent] = []
    for start_sec, end_sec, symbol, conf in raw_chords:
        if merged and merged[-1].symbol == symbol:
            prev = merged[-1]
            total_dur = max(1e-3, end_sec - prev.start_sec)
            prev_dur = max(1e-3, prev.end_sec - prev.start_sec)
            cur_dur = max(1e-3, end_sec - start_sec)
            avg_conf = (prev.confidence * prev_dur + conf * cur_dur) / total_dur
            merged[-1] = ChordEvent(
                start_sec=round(prev.start_sec, 3),
                end_sec=round(end_sec, 3),
                symbol=symbol,
                fingering_frets=prev.fingering_frets,
                confidence=round(avg_conf, 3),
            )
        else:
            merged.append(
                ChordEvent(
                    start_sec=round(start_sec, 3),
                    end_sec=round(end_sec, 3),
                    symbol=symbol,
                    fingering_frets=chord_to_fingering(symbol),
                    confidence=round(conf, 3),
                )
            )

    min_chord_sec = max(1.0, (60.0 / bpm) * 1.8)
    chords: List[ChordEvent] = []
    for ch in merged:
        dur = ch.end_sec - ch.start_sec
        if (chords and chords[-1].symbol != "N.C." and ch.symbol != "N.C."
                and dur < min_chord_sec and ch.confidence < 0.62):
            chords[-1] = ChordEvent(
                start_sec=chords[-1].start_sec,
                end_sec=ch.end_sec,
                symbol=chords[-1].symbol,
                fingering_frets=chords[-1].fingering_frets,
                confidence=chords[-1].confidence,
            )
        elif chords and chords[-1].symbol == ch.symbol:
            chords[-1] = ChordEvent(
                start_sec=chords[-1].start_sec,
                end_sec=ch.end_sec,
                symbol=ch.symbol,
                fingering_frets=ch.fingering_frets,
                confidence=round((chords[-1].confidence + ch.confidence) / 2, 3),
            )
        else:
            chords.append(ch)

    capo = suggest_capo(chords)
    return round(duration_sec, 2), round(bpm, 1), beats, chords, capo
