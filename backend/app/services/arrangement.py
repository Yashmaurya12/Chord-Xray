"""Pure bar voting and loop detection."""
from collections import Counter
from dataclasses import dataclass
from types import SimpleNamespace

import numpy as np

EASY = {"C", "D", "E", "G", "A", "Am", "Dm", "Em", "A7", "D7", "E7", "G7", "Cadd9"}
OPEN_SHAPES = {"C", "G", "D", "A", "E", "Am", "Em", "Dm"}
PITCHES = "C Db D Eb E F Gb G Ab A Bb B".split()
PITCH_INDEX = {p: i for i, p in enumerate(PITCHES)} | dict(zip(("C#", "D#", "F#", "G#", "A#"), (1, 3, 6, 8, 10)))


def transpose(symbol, offset):
    if not symbol or symbol == "N.C.":
        return symbol
    size = 2 if symbol[1:2] in ("b", "#") else 1
    return PITCHES[(PITCH_INDEX[symbol[:size]] + offset) % 12] + symbol[size:]


def vote_bars(events, boundaries, beat_duration):
    # Merge beat predictions into runs for recurring-low-confidence checks.
    runs = []
    for event in events:
        if runs and event.symbol == runs[-1][-1].symbol and abs(event.start_sec - runs[-1][-1].end_sec) < .01:
            runs[-1].append(event)
        else:
            runs.append([event])
    recurring = Counter(run[0].symbol for run in runs if run[-1].end_sec - run[0].start_sec >= beat_duration * .85)
    excluded = {id(event) for run in runs if run[-1].end_sec - run[0].start_sec < beat_duration * .85 for event in run}
    output = []
    cursor = 0
    for start, end in zip(boundaries, boundaries[1:]):
        while cursor < len(events) and events[cursor].end_sec <= start:
            cursor += 1
        weights = Counter()
        for i in range(cursor, len(events)):
            chord = events[i]
            if chord.start_sec >= end:
                break
            if id(chord) in excluded or chord.symbol == "N.C." or chord.confidence < .6 and recurring[chord.symbol] < 3:
                continue
            overlap = min(end, chord.end_sec) - max(start, chord.start_sec)
            weights[chord.symbol] += max(0, overlap) * chord.confidence
        symbol, weight = weights.most_common(1)[0] if weights else ("", 0)
        output.append(symbol if weight >= (end - start) * .29 else "")
    return output


@dataclass
class Loop:
    symbols: list[str]
    starts: list[int]
    coverage: float


def find_loop(bars: list[str]) -> Loop | None:
    best = None
    for period in (2, 4, 8):
        if len(bars) < period * 2:
            continue
        groups = [bars[i:i + period] for i in range(len(bars) - period + 1)]
        seen = set()
        for seed in groups:
            key = tuple(seed)
            if not all(seed) or key in seen:
                continue
            seen.add(key)
            hits = []
            for i, group in enumerate(groups):
                required = period if period == 2 else period - 1
                if (not hits or i - hits[-1] >= period) and sum(a == b for a, b in zip(seed, group)) >= required:
                    hits.append(i)
            if len(hits) < 2:
                continue
            votes = [Counter(bars[i + slot] for i in hits if bars[i + slot]) for slot in range(period)]
            voted = [vote.most_common(1)[0][0] if vote else seed[slot] for slot, vote in enumerate(votes)]
            if not 2 <= len(set(voted)) <= 5:
                continue
            # Keep only occurrences still well supported after voting.
            hits = [i for i in hits if sum(a == b for a, b in zip(voted, groups[i])) >= required]
            coverage = sum(sum(a == b for a, b in zip(voted, groups[i])) for i in hits) / len(bars)
            if len(hits) >= 2 and coverage >= .42 and (best is None or coverage > best.coverage + .035):
                best = Loop(voted, hits, coverage)
    return best


def find_change_loop(slots: list[str]) -> Loop | None:
    """Find an audible section repeat even when it covers little of the full song."""
    best = None
    best_rank = None
    for period in (3, 4, 6, 8):
        for start in range(len(slots) - 2 * period + 1):
            seed = slots[start:start + period]
            if not all(seed) or not 3 <= len(set(seed)) <= 5:
                continue
            if any(seed == seed[:width] * (period // width) for width in range(1, period) if period % width == 0):
                continue
            starts = []
            for index in range(start % period, len(slots) - period + 1, period):
                phrase = slots[index:index + period]
                if sum(a == b for a, b in zip(seed, phrase)) >= period - 1:
                    starts.append(index)
            adjacent = any(b - a == period for a, b in zip(starts, starts[1:]))
            # Two exact copies plus a consecutive pair protect against a coincidental match.
            exact = sum(slots[index:index + period] == seed for index in starts)
            if not adjacent or exact < 2:
                continue
            votes = [Counter(slots[index + offset] for index in starts if slots[index + offset])
                     for offset in range(period)]
            voted = [max(vote, key=lambda symbol: (vote[symbol], symbol == seed[offset]))
                     for offset, vote in enumerate(votes)]
            if not 3 <= len(set(voted)) <= 5:
                continue
            exact_voted = [index for index in starts if slots[index:index + period] == voted]
            if len(exact_voted) < 2:
                continue
            starts = [exact_voted[0], *[index for index in starts if index != exact_voted[0]]]
            agreement = sum(sum(a == b for a, b in zip(voted, slots[index:index + period])) for index in starts)
            # A distinct chord at each position avoids treating recurring pedal harmony as the main progression.
            rank = (len(set(voted)) / period, len(exact_voted), agreement, -period, -starts[0])
            if best_rank is None or rank > best_rank:
                best_rank = rank
                best = Loop(voted, starts, agreement / (period * len(starts)))
    return best


def simplify_bars(bars):
    observed = set(bars)
    result = []
    for chord in bars:
        simplified = chord[:-4] if chord.endswith("maj7") else chord[:-1] if chord.endswith("m7") else chord
        result.append(simplified if simplified in observed else chord)
    return result


def easiest_capo(chords):
    return min(range(8), key=lambda capo: sum(
        (0 if transpose(chord, -capo) in OPEN_SHAPES else
         1 if transpose(chord, -capo) in EASY else 3) for chord in set(chords)) + capo * .07)


def section_ranges(events, bars, meter, features=None, energies=None):
    """Split bar slots at strong chroma/energy novelty boundaries."""
    count = len(bars) - 1
    if count < 8:
        return [(0, count)] if count else []
    symbols = [vote_bars(events, bars[i:i + 2], 60 / 120)[0] for i in range(count)]
    novelty = [0.0] * count
    if features is not None and len(features) >= count:
        for i in range(1, count):
            left = features[max(0, i - 2):i].mean(axis=0)
            right = features[i:min(count, i + 2)].mean(axis=0)
            novelty[i] += float(np.linalg.norm(left - right))
    if energies is not None and len(energies) >= count:
        for i in range(1, count):
            left = float(np.mean(energies[max(0, i - 2):i]))
            right = float(np.mean(energies[i:min(count, i + 2)]))
            novelty[i] += abs(right - left)
    changes = [0]
    minimum = max(4, meter * 2)
    for i in range(minimum, count - minimum + 1):
        left = symbols[max(0, i - 2):i]
        right = symbols[i:i + 2]
        novelty_peak = novelty[i] >= max(novelty) * .6 if max(novelty, default=0) > 0 else False
        if (len(left) == 2 and len(right) == 2 and left != right) or novelty_peak:
            same_side = (i >= 4 and symbols[i - 4:i - 2] == left) or (i + 4 <= count and symbols[i + 2:i + 4] == right)
            if same_side:
                changes.append(i)
    changes.append(count)
    # Avoid tiny fragments; preserve the full track as one fallback section.
    merged = [changes[0]]
    for edge in changes[1:]:
        if edge - merged[-1] < minimum and edge != count:
            continue
        merged.append(edge)
    if merged[-1] != count:
        merged.append(count)
    return list(zip(merged, merged[1:]))


def _best_fit(slots):
    for period in (8, 4, 2):
        if len(slots) < period:
            continue
        candidates = []
        for start in range(len(slots) - period + 1):
            phrase = slots[start:start + period]
            if not any(phrase):
                continue
            counts = [Counter(slots[i + offset] for i in range(len(slots) - period + 1)
                              if slots[i + offset]) for offset in range(period)]
            voted = [vote.most_common(1)[0][0] if vote else phrase[offset]
                     for offset, vote in enumerate(counts)]
            if not 1 <= len(set(filter(None, voted))) <= 5:
                continue
            agreement = sum(a == b for a, b in zip(voted, phrase)) / period
            candidates.append((agreement, sum(bool(c) for c in voted), -start, voted, start))
        if candidates:
            _, _, _, symbols, start = max(candidates)
            return Loop(symbols, [start], .0)
    return None


def build_arrangement(events, rhythm, key, section_features=None, section_energy=None):
    bars = vote_bars(events, rhythm.bars, 60 / rhythm.bpm)
    simple = simplify_bars(bars)
    loop = find_loop(simple)
    boundaries = rhythm.bars
    beats_per_change = rhythm.meter
    if rhythm.meter == 4 and len(rhythm.beats) >= 16:
        # The first detected beat may be either half-bar phase.
        candidates = []
        for phase in (0, 1):
            edges = rhythm.beats[phase::2]
            slots = simplify_bars(vote_bars(events, edges, 60 / rhythm.bpm))
            candidate = find_change_loop(slots)
            if candidate:
                candidates.append((candidate, edges, slots))
        if candidates:
            alternative, edges, slots = max(candidates, key=lambda item: (
                len(set(item[0].symbols)) / len(item[0].symbols),
                sum(item[2][index:index + len(item[0].symbols)] == item[0].symbols
                    for index in item[0].starts),
                len(item[0].starts)))
            if not loop or len(set(loop.symbols)) < len(set(alternative.symbols)):
                loop, boundaries, simple = alternative, edges, slots
                beats_per_change = 2
    symbols = loop.symbols if loop else []
    capo = easiest_capo(symbols)
    sections = []
    section_occurrences = []
    section_ranges_found = section_ranges(events, rhythm.bars, rhythm.meter, section_features, section_energy)
    names = ["Intro", "Verse", "Chorus", "Bridge", "Outro"]
    section_patterns = []
    section_bar_ranges = []
    for index, (left, right) in enumerate(section_ranges_found):
        region = simple[left:right]
        selected = find_loop(region) or find_change_loop(region) or _best_fit(region)
        if not selected:
            continue
        title = names[min(index, len(names) - 1)]
        start_slots = [left + start for start in selected.starts]
        fit = float(selected.coverage)
        section_patterns.append((title, selected.symbols, start_slots, fit,
                                 fit < .42 or len(selected.starts) < 2))
        section_bar_ranges.append((left, right))
    # Repeat voting favors common bars, so it can erase a valid two-bar chord
    # event from a section's practice view. Preserve such locally supported
    # phrases as explicit low-confidence alternatives; never rewrite the
    # decoded timeline or promote them to the globally repeated loop.
    represented = {chord for _, progression, _, _, _ in section_patterns for chord in progression}
    bar_duration = float(np.median(np.diff(rhythm.bars))) if len(rhythm.bars) > 2 else 0.0
    for section_index, (left, right) in enumerate(section_ranges_found):
        region = simple[left:right]
        section_chords = {chord for chord in region if chord}
        missing = section_chords - represented
        for chord in sorted(missing):
            pair_starts = [offset for offset in range(len(region) - 1)
                           if region[offset] == chord and region[offset + 1] == chord]
            if not pair_starts:
                support = [(max(0.0, min(event.end_sec, rhythm.bars[-1]) - max(event.start_sec, rhythm.bars[0])),
                            event.confidence)
                           for event in events if event.symbol == chord]
                supported_seconds = sum(duration for duration, _ in support)
                mean_confidence = (sum(duration * confidence for duration, confidence in support)
                                   / max(supported_seconds, 1e-12))
                if supported_seconds >= max(.75 * bar_duration, 1.5 * 60 / rhythm.bpm) and mean_confidence >= .45:
                    pair_starts = [offset for offset, slot in enumerate(region) if slot == chord]
            if not pair_starts:
                continue
            period = 4 if len(region) >= 4 else 2
            phrases = []
            for pair_start in pair_starts:
                first_start = max(0, pair_start - period + 2)
                last_start = min(pair_start, len(region) - period)
                for start in range(first_start, last_start + 1):
                    phrase = region[start:start + period]
                    if (len(phrase) == period and all(phrase) and chord in phrase
                            and len(set(phrase)) <= 5):
                        phrases.append((sum(item == chord for item in phrase), -start, phrase, start))
            if not phrases:
                continue
            _, _, phrase, phrase_start = max(phrases)
            title = f"{names[min(section_index, len(names) - 1)]} alternate"
            section_patterns.append((title, phrase, [left + phrase_start], 0.0, True))
            section_bar_ranges.append((left + phrase_start, left + phrase_start + period))
            represented.update(phrase)
    # De-duplicate repeated section shapes while keeping the strongest evidence.
    unique_patterns = {}
    for title, progression, occurrences, fit, low in section_patterns:
        signature = tuple(progression)
        if signature not in unique_patterns or fit > unique_patterns[signature][3]:
            unique_patterns[signature] = (title, progression, occurrences, fit, low)
    if not unique_patterns and simple:
        fallback = _best_fit(simple)
        if fallback:
            unique_patterns[tuple(fallback.symbols)] = ("Song", fallback.symbols, fallback.starts, 0.0, True)
    sections = []
    section_occurrences = []
    section_ranges_out = []
    for title, progression, occurrences, fit, low in unique_patterns.values():
        source_range = next((bounds for candidate, bounds in zip(section_patterns, section_bar_ranges)
                             if candidate[0] == title and candidate[1] == progression), None)
        sections.append({"name": title, "progression": progression, "confidence": round(fit, 3),
                         "low_confidence": low, "repeat_fit": round(fit, 3),
                         "loop_length_bars": len(progression)})
        section_occurrences.append(occurrences)
        section_ranges_out.append(list(source_range) if source_range else [0, len(simple)])
    primary = next(iter(unique_patterns.values()), None)
    if (not loop or loop.coverage < .42) and primary:
        _, symbols, starts, _, _ = primary
        loop = Loop(symbols, starts, primary[3])
        capo = easiest_capo(symbols)
    if loop and (not loop.starts or loop.coverage < .42):
        loop = Loop(loop.symbols, loop.starts, 0.0)
    if loop:
        used = {start + i for start in loop.starts for i in range(len(symbols))}
        start = 0
        while start < len(simple):
            if start in used:
                start += 1
                continue
            end = start
            while end < len(simple) and end not in used:
                end += 1
            alternate = find_loop(simple[start:end])
            if (alternate and alternate.symbols != symbols and
                    not any(section["progression"] == alternate.symbols for section in sections) and
                    len(set(symbols + alternate.symbols)) <= 5):
                name = "Intro" if start == 0 else "Outro" if end == len(simple) else f"Alternate section {len(sections) + 1}"
                sections.append({"name": name, "progression": alternate.symbols})
                section_occurrences.append([start + offset for offset in alternate.starts])
            start = end
    return {
        "key": key or "Unknown", "capo": capo, "loop_length_bars": len(symbols),
        "progression": [{"bar": i + 1, "chord": chord, "shape": transpose(chord, -capo)}
                        for i, chord in enumerate(symbols)],
        "unique_chords": list(dict.fromkeys(symbols)),
        "strumming": {"pattern": rhythm.pattern, "feel": "Straight eighths",
                      "note": "Timing estimated from attacks; directions suggested." if rhythm.pattern_confidence >= .4
                      else "Suggested pattern; repeated guitar attacks were inconclusive."},
        "sections": sections,
        "confidence": round(loop.coverage, 3) if loop else 0,
        "low_confidence": not loop or loop.coverage < .42,
        "notes": ("Repeated two-beat changes. Fit measures agreement within the matching section."
                  if beats_per_change == 2 else "Repeat vote on estimated bars.") if loop else "No short progression repeated reliably enough.",
        "repeat_starts": loop.starts if loop else [], "section_occurrences": section_occurrences,
        "section_ranges": section_ranges_out, "bar_chords": bars,
        "change_boundaries": boundaries, "beats_per_change": beats_per_change,
    }


def refresh_cached_arrangement(track):
    """Update the practice view for existing tracks using their stored timing and chords."""
    previous = track.arrangement or {}
    if previous.get("change_boundaries") is not None:
        return track
    meter = int(track.meta.time_signature.split("/")[0]) if track.meta.time_signature[:1].isdigit() else 4
    meter = max(1, meter)
    duration = track.meta.duration_sec
    if track.meta.bpm <= 0 or duration <= 0:
        return track
    beats = sorted({beat for beat in track.beats if 0 <= beat < duration})
    bars = track.bar_boundaries or sorted({0.0, *beats[::meter], duration})
    if len(bars) < 3:
        return track
    default_pattern = "D - D U - U D U" if meter == 4 else " ".join(["D -"] * meter)
    previous_strumming = previous.get("strumming", {})
    rhythm = SimpleNamespace(bpm=track.meta.bpm, meter=meter, beats=beats, bars=bars,
                             pattern=previous_strumming.get("pattern") or default_pattern, pattern_confidence=0)
    arrangement = build_arrangement(track.chords, rhythm, track.meta.key or previous.get("key"))
    if previous_strumming:
        arrangement["strumming"] = previous_strumming
    if not arrangement["progression"] and previous.get("progression"):
        return track
    meta = track.meta.model_copy(update={"suggested_capo": arrangement["capo"]}) if arrangement["progression"] else track.meta
    return track.model_copy(update={"arrangement": arrangement, "bar_boundaries": bars, "meta": meta})
