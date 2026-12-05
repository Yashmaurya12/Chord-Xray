"""Stem-specific chroma and key-aware chord decoding."""
import librosa
import numpy as np

from app.config import settings
from app.services.analyzer import chord_to_fingering
from app.schemas.track import ChordEvent
from app.services.rhythm import HOP, SR
from app.services.confidence import calibrate_confidence, load_calibration
from app.services.neural_chords import crema_posteriors, neural_posteriors
from app.services.arrangement import PITCH_INDEX

SHARPS = "C C# D D# E F F# G G# A A# B".split()
FLATS = "C Db D Eb E F Gb G Ab A Bb B".split()
QUALITIES = {
    "": (0, 4, 7), "m": (0, 3, 7), "7": (0, 4, 7, 10), "m7": (0, 3, 7, 10),
    "maj7": (0, 4, 7, 11), "sus2": (0, 2, 7), "sus4": (0, 5, 7),
    "dim": (0, 3, 6), "add9": (0, 2, 4, 7), "6": (0, 4, 7, 9),
    "m7b5": (0, 3, 6, 10), "aug": (0, 4, 8),
}
MAJOR = (0, 2, 4, 5, 7, 9, 11)
MINOR = (0, 2, 3, 5, 7, 8, 10)
FLAT_KEYS = {(1, False), (3, False), (5, False), (8, False), (10, False),
             (0, True), (2, True), (3, True), (5, True), (7, True), (10, True)}


def estimate_key(chroma: np.ndarray) -> tuple[int, bool]:
    profile = chroma.mean(axis=0)
    if np.linalg.norm(profile) <= 1e-8:
        return 0, False
    profiles = np.array([[6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
                         [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]])
    templates = np.stack([np.roll(pattern - pattern.mean(), root)
                          for pattern in profiles for root in range(12)])
    scores = templates @ (profile - profile.mean()) / np.linalg.norm(templates, axis=1)
    index = int(np.argmax(scores))
    return index % 12, index >= 12


def _chord_root_quality(symbol):
    if not symbol or symbol == "N.C.":
        return None, None
    root_name = symbol[:2] if symbol[1:2] in ("#", "b") else symbol[:1]
    root_name = {"Db": "C#", "Eb": "D#", "Gb": "F#", "Ab": "G#", "Bb": "A#"}.get(root_name, root_name)
    if root_name not in SHARPS:
        return None, None
    quality = symbol[len(symbol[:2] if symbol[1:2] in ("#", "b") else symbol[:1]):]
    if quality.startswith("dim") or quality == "m7b5":
        kind = "dim"
    elif quality.startswith("m") and not quality.startswith("maj"):
        kind = "minor"
    else:
        kind = "major"
    return SHARPS.index(root_name), kind


def estimate_chord_key(events):
    """Estimate major/minor key by duration-weighting chord roots and diatonic quality."""
    major_quality = ("major", "minor", "minor", "major", "major", "minor", "dim")
    minor_quality = ("minor", "dim", "major", "minor", "minor", "major", "major")
    candidates = []
    total = 0.0
    usable = []
    for event in events:
        root, quality = _chord_root_quality(event.symbol)
        duration = max(0.0, float(event.end_sec) - float(event.start_sec))
        if root is None or duration <= 0:
            continue
        total += duration
        usable.append((root, quality, duration))
    if not total:
        return None, 0.0, 0.0

    for root in range(12):
        for minor, scale, qualities in ((False, MAJOR, major_quality),
                                        (True, MINOR, minor_quality)):
            weighted = tonic_weight = 0.0
            for chord_root, quality, duration in usable:
                offset = (chord_root - root) % 12
                if offset not in scale:
                    continue
                degree = scale.index(offset)
                quality_fit = 1.0 if quality == qualities[degree] else .35
                # A major V in minor keys is common and is represented by the
                # natural minor scale's fifth-degree chord.
                if minor and offset == 7 and quality == "major":
                    quality_fit = .85
                weighted += duration * (.62 + .38 * quality_fit)
                if offset == 0:
                    tonic_weight += duration
            compatibility = weighted / total
            # A small tonic-duration tie-breaker helps choose between relative
            # major/minor keys without allowing one tonic event to dominate.
            score = compatibility + .025 * tonic_weight / total
            name = (FLATS if (root, minor) in FLAT_KEYS else SHARPS)[root]
            candidates.append({"key": name + (" minor" if minor else " major"),
                               "score": score, "compatibility": compatibility,
                               "tonic_fraction": tonic_weight / total})
    candidates.sort(key=lambda item: (item["score"], item["tonic_fraction"]), reverse=True)
    winner = candidates[0]
    winning_scale = _key_pitch_classes(winner["key"])
    next_different_scale = next((item for item in candidates[1:]
                                 if _key_pitch_classes(item["key"]) != winning_scale), None)
    margin = winner["score"] - next_different_scale["score"] if next_different_scale else 0.0
    return winner["key"], float(winner["compatibility"]), float(margin)


def _key_root_mode(key):
    if not key:
        return None, False
    parts = key.split()
    root_name = parts[0]
    root_name = {"Db": "C#", "Eb": "D#", "Gb": "F#", "Ab": "G#", "Bb": "A#"}.get(root_name, root_name)
    return (SHARPS.index(root_name), len(parts) > 1 and parts[1] == "minor") if root_name in SHARPS else (None, False)


def _key_pitch_classes(key):
    root, minor = _key_root_mode(key)
    if root is None:
        return None
    return frozenset((root + step) % 12 for step in (MINOR if minor else MAJOR))


def keys_share_scale(first, second):
    """Return whether two key names describe the same diatonic pitch set."""
    first_scale = _key_pitch_classes(first)
    return first_scale is not None and first_scale == _key_pitch_classes(second)


def viterbi(scores: np.ndarray, change_cost: float = .28) -> list[int]:
    if not len(scores):
        return []
    states = scores.shape[1]
    transition = np.full((states, states), -change_cost)
    np.fill_diagonal(transition, 0)
    value = scores[0].copy()
    back = []
    for row in scores[1:]:
        ways = value[:, None] + transition
        back.append(np.argmax(ways, axis=0))
        value = row + np.max(ways, axis=0)
    path = [int(np.argmax(value))]
    for previous in reversed(back):
        path.append(int(previous[path[-1]]))
    return path[::-1]


def _slices(features: np.ndarray, boundaries: list[float]) -> np.ndarray:
    rows = []
    for start, end in zip(boundaries, boundaries[1:]):
        a = min(features.shape[1] - 1, int(start * SR / HOP))
        b = min(features.shape[1], max(a + 1, int(end * SR / HOP)))
        rows.append(features[:, a:b].mean(axis=1))
    return np.asarray(rows)


def quantize_events(events, edges):
    """Reduce noisy chord events to duration/confidence-weighted bar slots."""
    output = []
    for start, end in zip(edges, edges[1:]):
        weights = {}
        overlaps = []
        for event in events:
            overlap = max(0, min(end, event.end_sec) - max(start, event.start_sec))
            if overlap:
                overlaps.append((event, overlap))
                weights[event.symbol] = weights.get(event.symbol, 0) + overlap * event.confidence
        symbol = max(weights, key=weights.get) if weights else "N.C."
        source = max((event for event, overlap in overlaps if overlap and event.symbol == symbol),
                     key=lambda event: event.confidence, default=None)
        if source:
            output.append(source.model_copy(update={"start_sec": round(start, 3), "end_sec": round(end, 3),
                "confidence": round(min(source.confidence, weights[symbol] / max(.001, end - start)), 3)}))
        else:
            output.append(ChordEvent(start_sec=start, end_sec=end, symbol="N.C.",
                                     fingering_frets=[-1] * 6, confidence=0.0))
    return output


def _symbol_parts(symbol):
    if not symbol or symbol == "N.C.":
        return None
    width = 2 if symbol[:2] in PITCH_INDEX else 1
    root = PITCH_INDEX.get(symbol[:width])
    quality = symbol[width:]
    return (root, quality) if root is not None and quality in QUALITIES else None


def _crema_symbol_parts(label):
    if label in ("N", "N.C."):
        return "N", None
    if label == "X":
        return "X", None
    if ":" not in label:
        return _symbol_parts(label) or (None, None)
    root_name, model_quality = label.split(":", 1)
    root = PITCH_INDEX.get(root_name)
    quality = {
        "maj": "", "min": "m", "min7": "m7", "maj6": "", "min6": "m", "minmaj7": "m7",
        "hdim7": "m7b5", "dim7": "dim",
    }.get(model_quality, model_quality)
    return (root, quality) if root is not None else (None, None)


def _ensemble_neural_scores(scores, probabilities, labels, frame_hop, boundaries, candidates):
    """Align CREMA frame probabilities to chord slots and make ONNX the primary score."""
    if probabilities is None:
        return scores
    weight = float(np.clip(settings.neural_chord_weight, 0.0, 1.0))
    if not weight:
        return scores
    aligned = np.zeros((len(boundaries) - 1, len(labels)), dtype=float)
    for slot, (start, end) in enumerate(zip(boundaries, boundaries[1:])):
        low = max(0, int(np.floor(start / frame_hop)))
        high = min(len(probabilities), max(low + 1, int(np.ceil(end / frame_hop))))
        if high > low:
            aligned[slot] = probabilities[low:high].mean(axis=0)
        elif len(probabilities):
            aligned[slot] = probabilities[min(len(probabilities) - 1, low)]
    mapped = np.zeros((len(aligned), len(candidates)), dtype=float)
    no_chord = np.zeros(len(aligned), dtype=float)
    for model_index, label in enumerate(labels):
        root, quality = _crema_symbol_parts(str(label))
        if root in (None, "N", "X"):
            if root in ("N", "X"):
                no_chord += aligned[:, model_index]
            continue
        else:
            candidate_index = next((i for i, (pc, kind, _) in enumerate(candidates)
                                    if pc == root and kind == quality), None)
            simpler_quality = {"7": "", "maj7": "", "m7": "m"}.get(quality)
            simple_index = next((i for i, (pc, kind, _) in enumerate(candidates)
                                if pc == root and kind == simpler_quality), None)
            if candidate_index is not None and simple_index is not None:
                simplify = scores[:, simple_index] > scores[:, candidate_index] + .025
                mapped[simplify, simple_index] += aligned[simplify, model_index]
                mapped[~simplify, candidate_index] += aligned[~simplify, model_index]
                continue
            if candidate_index is None:
                simple_quality = "m" if quality in ("m", "m7", "m7b5", "m6", "mmaj7") else ""
                candidate_index = next((i for i, (pc, kind, _) in enumerate(candidates)
                                        if pc == root and kind == simple_quality), None)
        if candidate_index is not None:
            mapped[:, candidate_index] += aligned[:, model_index]
    if not np.any(mapped):
        return scores
    local = np.exp((scores - scores.max(axis=1, keepdims=True)) / .18)
    local /= np.maximum(1e-12, local.sum(axis=1, keepdims=True))
    # CREMA predicts more qualities than the selected chord vocabulary can
    # represent. Renormalize the mapped classes, then lower neural influence
    # when much of its probability lands on unsupported chords or its mapped
    # candidates are ambiguous.
    supported_mass = mapped.sum(axis=1) + no_chord
    model = np.column_stack((mapped, no_chord))
    model /= np.maximum(1e-12, supported_mass[:, None])
    ordered = np.sort(model, axis=1)
    margin = ordered[:, -1] - ordered[:, -2]
    reliability = np.clip(supported_mass, 0.0, 1.0) * np.clip(margin / .25, .15, 1.0)
    slot_weight = weight * reliability
    fused = (1 - slot_weight[:, None]) * local + slot_weight[:, None] * model[:, :-1]
    fallback_no_chord = np.full(len(aligned), .05)
    fused_no_chord = ((1 - slot_weight) * fallback_no_chord
                      + slot_weight * model[:, -1])
    # Chroma similarity and probability logits have different scales. Log odds
    # against the model's N/X classes keep the explicit no-chord state calibrated.
    return np.log(np.maximum(fused, 1e-12)) - np.log(np.maximum(fused_no_chord[:, None], 1e-12))


def verify_chord_events(events, bar_chroma, bar_edges, enabled=True, threshold=.62, calibration=None):
    """Attach a chroma residual and optional calibrated confidence to each chord slot."""
    verified = []
    for event in events:
        raw = float(event.raw_confidence if event.raw_confidence is not None else event.confidence)
        residual = None
        low = None
        if enabled and event.symbol != "N.C." and len(bar_edges) > 1 and len(bar_chroma):
            center = (event.start_sec + event.end_sec) / 2
            bar_index = min(len(bar_chroma) - 1, max(0, int(np.searchsorted(bar_edges, center, side="right") - 1)))
            parsed = _symbol_parts(event.symbol)
            observed = np.asarray(bar_chroma[bar_index], dtype=float)
            if parsed and observed.shape == (12,):
                root, quality = parsed
                template = np.zeros(12, dtype=float)
                template[[(root + interval) % 12 for interval in QUALITIES[quality]]] = 1
                observed_norm = np.linalg.norm(observed)
                template_norm = np.linalg.norm(template)
                similarity = float(np.dot(observed, template) / max(1e-9, observed_norm * template_norm))
                residual = round(float(np.clip(1 - similarity, 0, 1)), 4)
                low = residual >= threshold
        update = {
            "raw_confidence": round(raw, 4),
            "calibrated_confidence": calibrate_confidence(raw, calibration),
            "verification_residual": residual,
            "low_confidence": low,
        }
        if event.symbol != "N.C." and len(event.alternatives) > 3:
            update["alternatives"] = event.alternatives[:3]
        verified.append(event.model_copy(update=update))
    return verified


def decode_harmony(guitar, bass, beats, duration, cents, vocabulary="standard", bass_bias=True,
                   bars=None, meter=4, neural_audio=None, combine_stem_neural=True):
    boundaries = sorted({0.0, duration, *[t for t in beats if 0 < t < duration]})
    harmonic = librosa.feature.chroma_cqt(y=guitar, sr=SR, hop_length=HOP, tuning=cents / 100)
    bass_chroma = librosa.feature.chroma_cqt(
        y=bass, sr=SR, hop_length=HOP, tuning=cents / 100, fmin=librosa.note_to_hz("C1"), n_octaves=3)
    key = estimate_key(_slices(harmonic, boundaries))
    # Keep the first two seconds (rounded up to a beat) independent of the beat grid.
    # Five hops let an isolated strum survive averaging without requiring a repeat.
    intro_end = next((t for t in boundaries if t >= 2.0), duration)
    intro_step = 5 * HOP / SR
    boundaries = sorted({*boundaries, *np.arange(intro_step, intro_end, intro_step)})
    intro = np.asarray(boundaries[:-1]) < intro_end
    guitar_beats = _slices(harmonic, boundaries)
    bass_beats = _slices(bass_chroma, boundaries)
    energy = _slices(librosa.feature.rms(y=guitar, hop_length=HOP), boundaries)[:, 0]
    bass_energy = _slices(librosa.feature.rms(y=bass, hop_length=HOP), boundaries)[:, 0]
    bass_beats[bass_energy < max(1e-5, np.max(bass_energy) * .055)] = 0
    root, minor = key
    names = FLATS if key in FLAT_KEYS else SHARPS
    scale = {(root + interval) % 12 for interval in (MINOR if minor else MAJOR)}
    kinds = list(QUALITIES)[:{"basic": 2, "standard": 7, "full": len(QUALITIES)}[vocabulary]]
    # Uploaded recordings default to stable triads and common seventh chords.
    if vocabulary == "full":
        kinds = [kind for kind in kinds if kind in ("", "m", "7", "m7", "maj7", "sus2", "sus4")]
    candidates = [(pc, kind, {(pc + i) % 12 for i in QUALITIES[kind]})
                  for pc in range(12) for kind in kinds]
    templates = np.zeros((len(candidates), 12))
    for index, (pc, kind, notes) in enumerate(candidates):
        templates[index, list(notes)] = 1
        templates[index, pc] = 1.12
    templates /= np.linalg.norm(templates, axis=1, keepdims=True)
    padded = np.pad(guitar_beats, ((1, 1), (0, 0)), mode="edge")
    smooth = .1 * padded[:-2] + .8 * padded[1:-1] + .1 * padded[2:]
    smooth[intro] = guitar_beats[intro]
    normalized = smooth / np.maximum(1e-6, np.linalg.norm(smooth, axis=1, keepdims=True))
    similarity = normalized @ templates.T
    scores = similarity.copy()
    for index, (pc, kind, notes) in enumerate(candidates):
        borrowed = (pc - root) % 12 in ({2, 5, 9, 11} if minor else {3, 5, 8, 10})
        scores[:, index] += .055 if notes <= scale else .022 if borrowed else 0
        if kind not in ("", "m"):
            scores[:, index] -= .035
        if bass_bias:
            scores[:, index] += .16 * bass_beats[:, pc]
            scores[:, index] += .035 * np.max(bass_beats[:, list(notes)], axis=1)
    silence = energy < max(1e-5, np.max(energy) * .025)
    # Judge quiet intro strums against the intro level, with pitch evidence to
    # keep silence and weak transients from becoming chord labels.
    intro_energy = _slices(
        librosa.feature.rms(y=guitar, frame_length=HOP, hop_length=HOP), boundaries
    )[:, 0]
    intro_chroma = guitar_beats[intro]
    pitch_count = np.count_nonzero(intro_chroma >= .32 * intro_chroma.max(axis=1, keepdims=True), axis=1)
    silence[intro] = (
        (intro_energy[intro] < max(1e-5, np.max(intro_energy[intro]) * .025))
        | (pitch_count < 2)
        | (similarity[intro].max(axis=1) < .72)
    )
    scores[silence] = -.5
    if settings.neural_chord_model and settings.neural_chord_labels:
        custom = neural_posteriors(guitar_beats, settings.neural_chord_model, settings.neural_chord_labels)
        if custom is not None:
            posteriors, labels = custom
            posteriors = np.exp(posteriors - posteriors.max(axis=1, keepdims=True))
            posteriors /= np.maximum(1e-12, posteriors.sum(axis=1, keepdims=True))
            scores = _ensemble_neural_scores(scores, posteriors, labels, 1.0,
                                             np.arange(len(guitar_beats) + 1), candidates)
    elif settings.neural_chord_model:
        model_audio = guitar if neural_audio is None else neural_audio
        primary = crema_posteriors(model_audio, SR, settings.neural_chord_model)
        if neural_audio is not None and combine_stem_neural:
            stem_posteriors = crema_posteriors(guitar, SR, settings.neural_chord_model)
            if (primary is not None and stem_posteriors is not None
                    and primary[1] == stem_posteriors[1]
                    and primary[0].shape == stem_posteriors[0].shape):
                primary = ((primary[0] + stem_posteriors[0]) / 2, primary[1], primary[2])
            elif primary is None:
                primary = stem_posteriors
        if primary is not None:
            posteriors, labels, frame_hop = primary
            scores = _ensemble_neural_scores(scores, posteriors, labels, frame_hop, boundaries, candidates)
    decode_scores = np.column_stack((scores, np.where(silence, 1, -.5)))
    intro_count = int(np.count_nonzero(intro))
    path = np.argmax(decode_scores[:intro_count], axis=1).tolist()
    path.extend(viterbi(decode_scores[intro_count:]))
    events = []
    for beat, index in enumerate(path):
        start, end = boundaries[beat:beat + 2]
        if index == len(candidates):
            events.append(ChordEvent(start_sec=start, end_sec=end, symbol="N.C.",
                                     fingering_frets=[-1] * 6, confidence=1.0))
            continue
        pc, kind, notes = candidates[index]
        alternatives = [names[candidates[i][0]] + candidates[i][1] for i in np.argsort(-scores[beat])
                        if i != index][:3]
        bass_column = bass_beats[beat]
        bass_pc = int(np.argmax(bass_column))
        bass_note = names[bass_pc] if bass_pc in notes and bass_column[bass_pc] >= .6 else None
        symbol = names[pc] + kind
        margin = scores[beat, index] - max(np.delete(scores[beat], index))
        confidence = float(np.clip(.78 * similarity[beat, index] + .22 * np.clip(margin / .12, 0, 1), 0, 1))
        events.append(ChordEvent(start_sec=start, end_sec=end, symbol=symbol,
                                 fingering_frets=chord_to_fingering(SHARPS[pc] + kind),
                                 confidence=round(confidence, 3), alternatives=alternatives,
                                 bass_note=bass_note))
    display_key = names[root] + (" minor" if minor else " major") if np.any(~silence) else None
    merged_intro = []
    for event in events[:intro_count]:
        if merged_intro and merged_intro[-1].symbol == event.symbol:
            previous = merged_intro[-1]
            best = event if event.confidence > previous.confidence else previous
            merged_intro[-1] = best.model_copy(
                update={"start_sec": previous.start_sec, "end_sec": event.end_sec})
        else:
            merged_intro.append(event)
    events = merged_intro + events[intro_count:]
    # Snap the harmonic timeline to bars or half-bars, using duration-weighted
    # chroma evidence within each slot to suppress brief melody/vocal bleed.
    bar_edges = sorted(set(bars or [0.0, *[t for t in beats if 0 < t < duration], duration]))
    if len(bar_edges) >= 2:
        slot_edges = set(bar_edges)
        for start, end in zip(bar_edges, bar_edges[1:]):
            slot_edges.add(start + (end - start) / 2)
        slot_edges = sorted(slot_edges)
        events = quantize_events(events, slot_edges)
    return display_key, events
