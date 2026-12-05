from app.services.fretboard import (
    BASS_TUNING,
    GUITAR_TUNING,
    get_candidates,
    midi_to_pitch_name,
    solve_fretboard_viterbi,
    solve_rhythm_fretboard,
)


def test_midi_to_pitch_name():
    assert midi_to_pitch_name(40) == "E2"
    assert midi_to_pitch_name(55) == "G3"
    assert midi_to_pitch_name(60) == "C4"


def test_guitar_candidates_g3():
    cands = get_candidates(55, GUITAR_TUNING)
    # G3 (55) is open 3rd string (3, 0), 4th string fret 5, 5th string fret 10, 6th string fret 15
    assert (3, 0) in cands
    assert (4, 5) in cands
    assert (5, 10) in cands
    assert (6, 15) in cands


def test_viterbi_avoids_large_hand_jumps():
    # Sequence around 5th position: A3 (57), C4 (60), D4 (62), E4 (64)
    raw = [
        {"start_sec": 0.1, "end_sec": 0.3, "midi": 57, "velocity": 0.8},
        {"start_sec": 0.35, "end_sec": 0.55, "midi": 60, "velocity": 0.8},
        {"start_sec": 0.6, "end_sec": 0.8, "midi": 62, "velocity": 0.8},
        {"start_sec": 0.85, "end_sec": 1.05, "midi": 64, "velocity": 0.8},
    ]
    solved = solve_fretboard_viterbi(raw, instrument="guitar")
    assert len(solved) == 4
    frets = [n.fret for n in solved]
    assert max(frets) - min(frets) <= 5


def test_viterbi_simultaneous_notes_use_distinct_strings():
    # Simultaneous G3 (55) and B3 (59)
    raw = [
        {"start_sec": 0.5, "end_sec": 1.0, "midi": 55, "velocity": 0.85},
        {"start_sec": 0.5, "end_sec": 1.0, "midi": 59, "velocity": 0.85},
    ]
    solved = solve_fretboard_viterbi(raw, instrument="guitar")
    assert len(solved) == 2
    assert solved[0].string != solved[1].string


def test_viterbi_bass_tuning():
    raw = [
        {"start_sec": 0.2, "end_sec": 0.7, "midi": 43, "velocity": 0.9},
        {"start_sec": 0.8, "end_sec": 1.2, "midi": 38, "velocity": 0.9},
    ]
    solved = solve_fretboard_viterbi(raw, instrument="bass")
    assert len(solved) == 2
    assert all(n.string in BASS_TUNING for n in solved)


def test_rhythm_keeps_overlapping_notes_on_distinct_strings():
    raw = [
        {"start_sec": 0.5, "end_sec": 1.5, "midi": 55, "velocity": 0.8},
        {"start_sec": 0.52, "end_sec": 1.1, "midi": 57, "velocity": 0.8},
        {"start_sec": 0.55, "end_sec": 1.2, "midi": 59, "velocity": 0.8},
    ]
    solved = solve_rhythm_fretboard(raw)
    assert [note.midi for note in solved] == [55, 57, 59]
    assert len({note.string for note in solved}) == 3
