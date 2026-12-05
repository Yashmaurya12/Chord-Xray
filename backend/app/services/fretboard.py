from typing import Dict, List, Optional, Tuple

from app.schemas.track import NoteEvent

NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

# Standard tuning MIDI pitches ordered from string 1 (highest) to string N (lowest)
GUITAR_TUNING: Dict[int, int] = {
    1: 64,  # E4
    2: 59,  # B3
    3: 55,  # G3
    4: 50,  # D3
    5: 45,  # A2
    6: 40,  # E2
}
GUITAR_TUNINGS: Dict[str, Dict[int, int]] = {
    "standard": GUITAR_TUNING,
    "half_step_down": {1: 63, 2: 58, 3: 54, 4: 49, 5: 44, 6: 39},
    "drop_d": {1: 64, 2: 59, 3: 55, 4: 50, 5: 45, 6: 38},
    "dadgad": {1: 62, 2: 57, 3: 55, 4: 50, 5: 45, 6: 38},
}

BASS_TUNING: Dict[int, int] = {
    1: 43,  # G2
    2: 38,  # D2
    3: 33,  # A1
    4: 28,  # E1
}


def midi_to_pitch_name(midi: int) -> str:
    octave = (midi // 12) - 1
    return f"{NOTE_NAMES[midi % 12]}{octave}"


def get_candidates(midi: int, tuning: Dict[int, int], max_fret: int = 24) -> List[Tuple[int, int]]:
    """Return all valid (string, fret) pairs for a given MIDI pitch."""
    candidates: List[Tuple[int, int]] = []
    for string_num, open_midi in sorted(tuning.items()):
        fret = midi - open_midi
        if 0 <= fret <= max_fret:
            candidates.append((string_num, fret))
    return candidates


def _emission_cost(string_num: int, fret: int) -> float:
    """Ergonomic cost of playing a single (string, fret) position."""
    if fret == 0:
        return 0.2  # Open strings are comfortable
    if fret <= 5:
        return 0.5 + fret * 0.08
    if fret <= 12:
        return 0.9 + (fret - 5) * 0.14
    return 2.0 + (fret - 12) * 0.35


def _transition_cost(
    prev: Tuple[int, int],
    curr: Tuple[int, int],
    dt_sec: float,
) -> float:
    """
    Ergonomic transition cost between two consecutive (string, fret) positions.
    Open strings (fret == 0) allow free hand repositioning; simultaneous notes
    cannot share the same physical string.
    """
    s1, f1 = prev
    s2, f2 = curr

    # Simultaneous or near-simultaneous onset (< 35ms): forbid same string
    if dt_sec < 0.035 and s1 == s2:
        return 1e6

    # Open string transitions are cheap
    if f1 == 0 or f2 == 0:
        return 0.35 + abs(s1 - s2) * 0.12

    fret_dist = abs(f1 - f2)
    string_dist = abs(s1 - s2)

    # Comfortable 4-fret hand box
    if fret_dist <= 3:
        shift_cost = fret_dist * 0.35
    else:
        shift_cost = 1.05 + (fret_dist - 3) * 0.85

    # Faster notes make large shifts harder
    tempo_factor = 1.4 if dt_sec < 0.18 else 1.0
    return (shift_cost + string_dist * 0.2) * tempo_factor


def solve_fretboard_viterbi(
    raw_notes: List[Dict],
    instrument: str = "guitar",
    max_fret: int = 24,
    tuning: Optional[Dict[int, int]] = None,
    position: Optional[int] = None,
) -> List[NoteEvent]:
    """
    Map raw transcribed MIDI notes to ergonomically optimal (string, fret)
    positions using Viterbi dynamic programming.
    """
    if not raw_notes:
        return []

    tuning = tuning or (GUITAR_TUNING if instrument == "guitar" else BASS_TUNING)
    prefix = "n" if instrument == "guitar" else "b"

    # Build candidate lists; drop notes outside instrument range
    valid_notes: List[Dict] = []
    candidate_lists: List[List[Tuple[int, int]]] = []
    for note in raw_notes:
        cands = get_candidates(note["midi"], tuning, max_fret=max_fret)
        if position is not None and position > 0:
            restricted = [(string, fret) for string, fret in cands
                          if fret == 0 or position <= fret <= position + 4]
            if restricted:
                cands = restricted
        if cands:
            valid_notes.append(note)
            candidate_lists.append(cands)

    if not valid_notes:
        return []

    n_steps = len(valid_notes)
    dp: List[List[float]] = []
    backptr: List[List[int]] = []

    # Initialization
    dp0 = [_emission_cost(s, f) for s, f in candidate_lists[0]]
    dp.append(dp0)
    backptr.append([-1] * len(candidate_lists[0]))

    # Forward pass
    for t in range(1, n_steps):
        dt = max(0.0, valid_notes[t]["start_sec"] - valid_notes[t - 1]["start_sec"])
        prev_cands = candidate_lists[t - 1]
        curr_cands = candidate_lists[t]
        curr_dp: List[float] = []
        curr_bp: List[int] = []

        for s_cur, f_cur in curr_cands:
            emit = _emission_cost(s_cur, f_cur)
            best_cost = float("inf")
            best_prev_idx = 0
            for prev_idx, prev_pos in enumerate(prev_cands):
                cost = dp[t - 1][prev_idx] + _transition_cost(prev_pos, (s_cur, f_cur), dt) + emit
                if cost < best_cost:
                    best_cost = cost
                    best_prev_idx = prev_idx
            curr_dp.append(best_cost)
            curr_bp.append(best_prev_idx)

        dp.append(curr_dp)
        backptr.append(curr_bp)

    # Backtrack
    chosen_indices = [0] * n_steps
    chosen_indices[-1] = min(range(len(dp[-1])), key=lambda i: dp[-1][i])
    for t in range(n_steps - 1, 0, -1):
        chosen_indices[t - 1] = backptr[t][chosen_indices[t]]

    result: List[NoteEvent] = []
    for idx, (note, cands, choice) in enumerate(zip(valid_notes, candidate_lists, chosen_indices), start=1):
        string_num, fret_num = cands[choice]
        result.append(
            NoteEvent(
                id=f"{prefix}_{idx:03d}",
                start_sec=note["start_sec"],
                end_sec=note["end_sec"],
                midi=note["midi"],
                pitch_name=midi_to_pitch_name(note["midi"]),
                string=string_num,
                fret=fret_num,
                velocity=note["velocity"],
            )
        )
    return result


def solve_rhythm_fretboard(raw_notes: List[Dict], tuning: Optional[Dict[int, int]] = None) -> List[NoteEvent]:
    """Keep overlapping notes on distinct strings, favoring comfortable frets."""
    occupied_until: Dict[int, float] = {}
    result: List[NoteEvent] = []
    for index, note in enumerate(raw_notes):
        positions = sorted(get_candidates(note["midi"], tuning or GUITAR_TUNING),
                           key=lambda pair: _emission_cost(*pair))
        start = note["start_sec"]
        position = next((pair for pair in positions if occupied_until.get(pair[0], 0) <= start), None)
        if position is None:
            continue
        string, fret = position
        occupied_until[string] = note["end_sec"]
        result.append(NoteEvent(
            id=f"r_{index}", start_sec=start, end_sec=note["end_sec"],
            midi=note["midi"], pitch_name=midi_to_pitch_name(note["midi"]),
            string=string, fret=fret, velocity=note["velocity"],
        ))
    return result
