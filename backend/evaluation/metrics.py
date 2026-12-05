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
