from pathlib import Path
from typing import Dict, List

from basic_pitch.inference import predict


def _filter_lead_line(notes: List[Dict], window_sec: float = 0.085) -> List[Dict]:
    """
    Collapse dense polyphonic chord-stack detections into a clean, playable
    lead melody line by keeping the highest-salience top voice per onset window.
    """
    if not notes:
        return []

    clusters: List[List[Dict]] = []
    for note in notes:
        if not clusters or (note["start_sec"] - clusters[-1][0]["start_sec"]) > window_sec:
            clusters.append([note])
        else:
            clusters[-1].append(note)

    lead: List[Dict] = []
    for cluster in clusters:
        # Favor higher melodic pitch + strong velocity
        best = max(cluster, key=lambda n: (n["midi"] * 0.04) + n["velocity"])
        if lead and lead[-1]["end_sec"] > best["start_sec"]:
            lead[-1] = {**lead[-1], "end_sec": round(best["start_sec"], 3)}
        if best["end_sec"] - best["start_sec"] >= 0.07:
            lead.append(best)
    return lead


def transcribe_stem(
    audio_path: Path,
    min_midi: int,
    max_midi: int,
    min_duration_sec: float = 0.09,
    onset_threshold: float = 0.62,
    frame_threshold: float = 0.45,
) -> List[Dict]:
    """
    Run Basic Pitch polyphonic transcription on an isolated stem and filter
    to the target instrument's MIDI pitch range.
    """
    if not audio_path.exists():
        return []

    _, _, note_events = predict(
        str(audio_path),
        onset_threshold=onset_threshold,
        frame_threshold=frame_threshold,
        minimum_note_length=min_duration_sec * 1000.0,
        minimum_frequency=None,
        maximum_frequency=None,
    )

    cleaned: List[Dict] = []
    for start_t, end_t, pitch_midi, amplitude, _bends in note_events:
        midi_int = int(round(pitch_midi))
        if midi_int < min_midi or midi_int > max_midi:
            continue
        dur = float(end_t - start_t)
        if dur < min_duration_sec:
            continue
        cleaned.append(
            {
                "technique": "Estimated bend or slide" if _bends is not None and len(_bends) and max(abs(float(x)) for x in _bends) >= 2 else None,
                "start_sec": round(float(start_t), 3),
                "end_sec": round(float(end_t), 3),
                "midi": midi_int,
                "velocity": round(float(max(0.05, min(1.0, amplitude))), 3),
            }
        )

    cleaned.sort(key=lambda n: (n["start_sec"], n["midi"]))
    return cleaned


def transcribe_guitar_and_bass(other_mp3: Path, bass_mp3: Path) -> Dict[str, List[Dict]]:
    """Transcribe lead guitar melody (E2..E6) and bass line (E1..G4)."""
    guitar_raw = transcribe_stem(
        other_mp3,
        min_midi=38,
        max_midi=88,
        min_duration_sec=0.09,
        onset_threshold=0.62,
        frame_threshold=0.45,
    )
    guitar_lead = _filter_lead_line(guitar_raw, window_sec=0.09)

    bass_raw = transcribe_stem(
        bass_mp3,
        min_midi=28,
        max_midi=67,
        min_duration_sec=0.1,
        onset_threshold=0.55,
        frame_threshold=0.4,
    )
    bass_clean = _filter_lead_line(bass_raw, window_sec=0.08)
    return {"guitar": guitar_lead, "guitar_rhythm": guitar_raw, "bass": bass_clean}
