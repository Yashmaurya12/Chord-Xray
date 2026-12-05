"""Pitch evidence and voicing-aware guitar tab assignment."""
from bisect import bisect_left
from functools import lru_cache
from itertools import product

from app.schemas.track import NoteEvent
from app.services.fretboard import GUITAR_TUNING, GUITAR_TUNINGS, get_candidates, midi_to_pitch_name
from app.services.harmony import QUALITIES
from app.services.arrangement import PITCH_INDEX


def verify_onsets(notes, onsets, tolerance=.05):
    verified = []
    for note in notes:
        start = note["start_sec"]
        i = bisect_left(onsets, start)
        nearby = onsets[max(0, i - 1):i + 1]
        if not len(nearby):
            continue
        error = min(abs(start - time) for time in nearby)
        if error <= tolerance + 1e-9:
            verified.append({**note, "confidence": round(.55 + .35 * (1 - error / tolerance), 3)})
    return verified


@lru_cache(maxsize=512)
def playable_voicing(symbol: str, tuning: tuple[int, ...], hint: tuple[int, ...]) -> tuple[int, ...]:
    if symbol == "N.C.":
        return (-1,) * 6
    length = 2 if symbol[1:2] in ("#", "b") else 1
    root = PITCH_INDEX[symbol[:length]]
    required = {(root + i) % 12 for i in QUALITIES[symbol[length:]]}
    if len(hint) == 6:
        played = {(m + f) % 12 for m, f in zip(tuning, hint) if f >= 0}
        fretted = [f for f in hint if f > 0]
        if played == required and (not fretted or max(fretted) - min(fretted) <= 4):
            return hint
    best = None
    for position in range(1, 13):
        choices = [[-1, *[f for f in [0, *range(position, position + 5)] if (m + f) % 12 in required]]
                   for m in tuning]
        for frets in product(*choices):
            pitches = [m + f for m, f in zip(tuning, frets) if f >= 0]
            if {p % 12 for p in pitches} != required:
                continue
            score = (min(pitches) % 12 != root, position, frets.count(-1), sum(max(f, 0) for f in frets))
            if best is None or score < best[0]:
                best = score, frets
        if best is not None and not best[0][0]:
            break
    return best[1] if best else (-1,) * 6


def detect_guitar_tuning(notes, override="auto"):
    if override in GUITAR_TUNINGS:
        return override
    low = [note["midi"] for note in notes if note["midi"] < 42]
    if low.count(38) >= max(3, len(low) // 6) and low.count(38) > low.count(39) * 2:
        return "drop_d"
    if low.count(39) >= max(3, len(low) // 6) and low.count(39) > low.count(38) * 2:
        return "half_step_down"
    weighted = [note for note in notes if 35 <= note["midi"] <= 67]
    if len(weighted) < 12:
        return "standard"
    scores = {}
    for name, tuning in GUITAR_TUNINGS.items():
        opens = set(tuning.values())
        scores[name] = sum(float(note.get("confidence", note.get("velocity", 1.0)))
                           for note in weighted if note["midi"] in opens)
    ranked = sorted(scores.items(), key=lambda item: item[1], reverse=True)
    if ranked[0][1] >= len(weighted) * .18 and ranked[0][1] - ranked[1][1] >= len(weighted) * .12:
        return ranked[0][0]
    return "standard"


def detect_bass_strings(notes, configured=0):
    if configured in (4, 5):
        return configured
    lowest = [note["midi"] for note in notes if note["midi"] <= 26]
    return 5 if len(lowest) >= 3 else 4


def infer_tuning(notes):
    tuning = detect_guitar_tuning(notes)
    labels = {"half_step_down": "Possible half-step-down tuning",
              "drop_d": "Possible Drop D tuning", "dadgad": "Possible DADGAD tuning"}
    return labels.get(tuning)


def assign_guitar_tab(notes, chords, prefix="n", tuning=None, position=None):
    tuning = tuning or GUITAR_TUNING
    sounding = {}
    previous_fret = 0
    events = []
    chord_index = 0
    cursor = 0
    while cursor < len(notes):
        start = notes[cursor]["start_sec"]
        limit = cursor + 1
        while limit < len(notes) and notes[limit]["start_sec"] - start <= .035:
            limit += 1
        while chord_index < len(chords) and chords[chord_index].end_sec <= start:
            chord_index += 1
        chord = chords[chord_index] if chord_index < len(chords) and chords[chord_index].start_sec <= start else None
        sounding = {string: item for string, item in sounding.items() if item[0] > start}
        occupied_frets = [fret for _, fret in sounding.values() if fret > 0]
        # Prefer keeping more verified pitches before optimizing the fingering cost.
        beam = [(0.0, frozenset(sounding), tuple(occupied_frets), [])]
        for index in range(cursor, limit):
            note = notes[index]
            options = get_candidates(note["midi"], tuning)
            if position is not None and position > 0:
                restricted = [(string, fret) for string, fret in options
                              if fret == 0 or position <= fret <= position + 4]
                if restricted:
                    options = restricted
            expanded = list(beam)
            for cost, used, hand, selection in beam:
                for string, fret in options:
                    if string in used:
                        continue
                    next_hand = (*hand, fret) if fret else hand
                    if next_hand and max(next_hand) - min(next_hand) > 4:
                        continue
                    matches = chord and chord.confidence >= .6 and chord.fingering_frets[6 - string] == fret
                    score = .08 * fret + .16 * abs(fret - previous_fret) - (.7 if matches else 0)
                    expanded.append((cost + score, used | {string}, next_hand, [*selection, (index, string, fret)]))
            beam = sorted(expanded, key=lambda item: (-len(item[3]), item[0]))[:24]
        _, _, _, selected = beam[0]
        for index, string, fret in selected:
            note = notes[index]
            sounding[string] = (note["end_sec"], fret)
            if fret:
                previous_fret = fret
            events.append(NoteEvent(id=f"{prefix}_{index:04}", start_sec=note["start_sec"], end_sec=note["end_sec"],
                midi=note["midi"], pitch_name=midi_to_pitch_name(note["midi"]), string=string,
                fret=fret, velocity=note["velocity"], confidence=note.get("confidence"),
                technique=note.get("technique")))
        cursor = limit
    return events
