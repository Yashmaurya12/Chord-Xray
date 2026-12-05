"""Small, dependency-light metrics shared by evaluation modes."""


def event_f_measure(predicted, reference, tolerance=0.07):
    remaining = sorted(float(value) for value in reference)
    hits = 0
    for value in sorted(float(value) for value in predicted):
        candidates = [i for i, target in enumerate(remaining) if abs(value - target) <= tolerance]
        if candidates:
            chosen = min(candidates, key=lambda i: abs(value - remaining[i]))
            remaining.pop(chosen)
            hits += 1
    precision = hits / max(1, len(predicted))
    recall = hits / max(1, len(reference))
    return 2 * precision * recall / max(1e-12, precision + recall)


def weighted_chord_metrics(predicted, reference):
    """Compute duration-weighted exact-symbol recall and accuracy.

    Each reference chord is {'start': seconds, 'end': seconds, 'symbol': name}.
    Predictions use the same shape.
    """
    total = correct = 0.0
    for truth in reference:
        start, end = float(truth["start"]), float(truth["end"])
        duration = max(0, end - start)
        total += duration
        matched = []
        for guess in predicted:
            overlap = max(0, min(end, float(guess["end"])) - max(start, float(guess["start"])))
            if overlap and guess.get("symbol") == truth.get("symbol"):
                matched.append((max(start, float(guess["start"])), min(end, float(guess["end"]))))
        covered_until = start
        for match_start, match_end in sorted(matched):
            if match_end > covered_until:
                correct += match_end - max(match_start, covered_until)
                covered_until = match_end
    return {"duration_weighted_symbol_accuracy": correct / max(total, 1e-12),
            "weighted_symbol_recall": correct / max(total, 1e-12)}


_PITCH_CLASSES = {name: index for index, name in enumerate(
    ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"))}
_PITCH_CLASSES.update({"Db": 1, "Eb": 3, "Gb": 6, "Ab": 8, "Bb": 10})


def chord_root(symbol):
    """Return an enharmonic-stable pitch class for a chord symbol."""
    if not symbol or symbol == "N.C.":
        return None
    root = symbol[:2] if symbol[1:2] in ("#", "b") else symbol[:1]
    return _PITCH_CLASSES.get(root)


def chord_root_agreement(predicted_symbols, reference_symbols):
    """Set precision/recall for chord roots, ignoring extensions and spelling."""
    predicted = {root for value in predicted_symbols if (root := chord_root(value)) is not None}
    reference = {root for value in reference_symbols if (root := chord_root(value)) is not None}
    overlap = len(predicted & reference)
    return {
        "root_precision": overlap / max(1, len(predicted)),
        "root_recall": overlap / max(1, len(reference)),
        "matched_roots": sorted(predicted & reference),
        "predicted_roots": sorted(predicted),
        "reference_roots": sorted(reference),
    }


def key_accuracy_category(predicted, reference_candidates):
    """Classify key agreement as exact, relative, parallel, semitone-off, or other."""
    def parse(value):
        if not isinstance(value, str):
            return None
        parts = value.strip().split()
        if not parts:
            return None
        pitch = _PITCH_CLASSES.get(parts[0])
        if pitch is None or len(parts) < 2:
            return None
        mode = parts[1].lower()
        return (pitch, mode.startswith("min")) if mode.startswith(("maj", "min")) else None

    guess = parse(predicted)
    if guess is None:
        return "other"
    candidates = reference_candidates if isinstance(reference_candidates, list) else [reference_candidates]
    ranks = {"exact": 0, "relative": 1, "parallel": 2, "semitone_off": 3, "other": 4}
    best = "other"
    for value in candidates:
        truth = parse(value)
        if truth is None:
            continue
        distance = (guess[0] - truth[0]) % 12
        if guess == truth:
            category = "exact"
        elif guess[1] != truth[1] and distance in (3, 9):
            category = "relative"
        elif guess[0] == truth[0] and guess[1] != truth[1]:
            category = "parallel"
        elif guess[1] == truth[1] and distance in (1, 11):
            category = "semitone_off"
        else:
            category = "other"
        if ranks[category] < ranks[best]:
            best = category
    return best
