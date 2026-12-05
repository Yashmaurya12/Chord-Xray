"""Run from backend with python -m evaluation.benchmark [--limit N] [--report PATH]."""
import argparse
import json
import time
from collections import defaultdict
from pathlib import Path
from tempfile import TemporaryDirectory

import librosa
import numpy as np
import soundfile as sf

from app.services.analyzer import analyze_beats_and_chords
from app.services.arrangement import build_arrangement, find_loop, transpose
from app.services.fretboard import GUITAR_TUNING, solve_rhythm_fretboard
from app.services.guitar_tabs import assign_guitar_tab, playable_voicing, verify_onsets
from app.services.harmony import QUALITIES, decode_harmony
from app.services.rhythm import SR, estimate_reference_cents, track_rhythm
from app.services.transcriber import transcribe_stem
from evaluation.metrics import event_f_measure


def root_of(symbol):
    if symbol == "N.C." or not symbol:
        return ""
    return symbol[:2] if symbol[1:2] in ("#", "b") else symbol[:1]


def make_stems(case):
    loop = case["loop"]
    meter = case.get("meter", 4)
    beat = 60 / case["bpm"]
    bar = beat * meter
    duration = len(loop) * 3 * bar
    guitar, bass, drums = (np.zeros(round(duration * SR), dtype=np.float32) for _ in range(3))
    rng = np.random.default_rng(13)
    truth = []

    def add(target, time, signal):
        index = round(time * SR)
        size = min(len(signal), len(target) - index)
        target[index:index + size] += signal[:size]

    for bar_index, symbol in enumerate(loop * 3):
        start = bar_index * bar
        root = root_of(symbol)
        from app.services.arrangement import PITCH_INDEX
        intervals = QUALITIES[symbol[len(root):]]
        pc = PITCH_INDEX[root]
        for i in range(meter):
            when = start + i * beat + .025
            for j, interval in enumerate(intervals):
                pitch = 48 + pc + interval
                frequency = 440 * 2 ** ((pitch - 69) / 12)
                t = np.arange(round(SR * beat * .81)) / SR
                wave = sum(np.sin(2 * np.pi * frequency * partial * t) / partial**1.7 for partial in (1, 2, 3))
                attack = when + j * .006
                add(guitar, attack, wave * np.minimum(1, t * 230) * np.exp(-t * 6) * .12)
                truth.append((attack, pitch))
            bass_pitch = 36 + pc + (intervals[1] if case.get("inversions") and bar_index % 2 else 0)
            t = np.arange(round(SR * beat * .75)) / SR
            add(bass, when, np.sin(2 * np.pi * 440 * 2 ** ((bass_pitch - 69) / 12) * t) * np.exp(-t * 9) * .35)
            transient = rng.normal(size=1300) * np.exp(-np.arange(1300) / (430 if i == 0 else 180))
            add(drums, when, transient * (.23 if i == 0 else .07))
    return guitar, bass, drums, truth, duration, bar


def note_f1(predicted, truth, tolerance=.05):
    remaining = defaultdict(list)
    for seconds, midi in truth:
        remaining[midi].append(seconds)
    hits = 0
    for note in sorted(predicted, key=lambda row: row.start_sec):
        options = remaining[note.midi]
        eligible = [i for i, start in enumerate(options) if abs(start - note.start_sec) <= tolerance + 1e-9]
        if eligible:
            options.pop(min(eligible, key=lambda i: abs(options[i] - note.start_sec)))
            hits += 1
    return 2 * hits / max(1, len(truth) + len(predicted))


def score_chords(events, case, length):
    loop = case["loop"]
    samples = np.arange(.025, len(loop) * 3 * length, .05)
    correct_root = correct_quality = 0
    index = 0
    for time in samples:
        while index + 1 < len(events) and events[index].end_sec <= time:
            index += 1
        actual = events[index].symbol if events and events[index].start_sec <= time < events[index].end_sec else ""
        expected = loop[int(time / length) % len(loop)]
        if actual and actual != "N.C.":
            correct_root += root_of(transpose(actual, 0)) == root_of(transpose(expected, 0))
            correct_quality += transpose(actual, 0) == transpose(expected, 0)
    return {"root": correct_root / len(samples), "root_and_quality": correct_quality / len(samples)}


def score_loop(predicted, expected):
    given = [transpose(chord, 0) for chord in predicted]
    truth = [transpose(chord, 0) for chord in expected]
    return any(given == truth[offset:] + truth[:offset] for offset in range(len(truth)))


def run(case, skip_tabs=False):
    timings = {}
    started = time.perf_counter()
    guitar, bass, drums, truth, duration, bar = make_stems(case)
    timings["fixture_generation"] = time.perf_counter() - started
    with TemporaryDirectory() as folder:
        paths = {name: Path(folder) / (name + ".wav") for name in ("other", "bass", "drums")}
        for name, audio in zip(paths, (guitar, bass, drums)):
            sf.write(paths[name], audio, SR)
        started = time.perf_counter()
        _, _, legacy_beats, legacy, _ = analyze_beats_and_chords(paths["other"], paths["drums"], paths["other"], paths["bass"])
        timings["legacy_analysis"] = time.perf_counter() - started
        started = time.perf_counter()
        rhythm = track_rhythm(drums, guitar, duration)
        timings["rhythm"] = time.perf_counter() - started
        started = time.perf_counter()
        cents = estimate_reference_cents(guitar)
        _, no_bass = decode_harmony(guitar, bass, rhythm.beats, duration, cents, bass_bias=False)
        key, decoded = decode_harmony(guitar, bass, rhythm.beats, duration, cents)
        timings["harmony"] = time.perf_counter() - started
        cut = [c for c in legacy if c.symbol != "N.C." and c.confidence >= .6]
        simple_baseline = [c.symbol for c in cut]
        exact = next((simple_baseline[:period] for period in (2, 4, 8)
                      if len(simple_baseline) >= period * 2 and simple_baseline[:period] == simple_baseline[period:period * 2]), [])
        started = time.perf_counter()
        arrangement = build_arrangement(decoded, rhythm, key)
        timings["arrangement"] = time.perf_counter() - started
        beat = 60 / case["bpm"]
        expected_beats = [index * beat + .025 for index in range(int(duration / beat))]
        expected_downbeats = [index * bar + .025 for index in range(int(duration / bar))]
        result = {
            "id": case["id"], "estimated_bpm": rhythm.bpm, "estimated_meter": rhythm.meter,
            "rhythm_tracker": rhythm.tracker,
            "beat_f_measure": event_f_measure(rhythm.beats, expected_beats),
            "downbeat_f_measure": event_f_measure(rhythm.bars[:-1], expected_downbeats),
            "meter_accuracy": float(rhythm.meter == case.get("meter", 4)),
            "legacy": score_chords(legacy, case, bar), "key_aware_no_bass": score_chords(no_bass, case, bar),
            "key_aware_bass": score_chords(decoded, case, bar),
            "legacy_exact_loop": score_loop(exact, case["loop"]),
            "repeat_voted_loop": score_loop([x["chord"] for x in arrangement["progression"]], case["loop"]),
            "stage_runtime_seconds": timings,
        }
        if not skip_tabs:
            tuning = tuple(GUITAR_TUNING[string] for string in range(6, 0, -1))
            decoded = [chord.model_copy(update={"fingering_frets": playable_voicing(
                chord.symbol, tuning, tuple(chord.fingering_frets))}) for chord in decoded]
            started = time.perf_counter()
            raw = transcribe_stem(paths["other"], min_midi=38, max_midi=88)
            timings["transcription"] = time.perf_counter() - started
            verified = verify_onsets(raw, rhythm.onsets)
            result["baseline_tab_f1"] = note_f1(solve_rhythm_fretboard(raw), truth)
            result["onset_gated_tab_f1"] = note_f1(solve_rhythm_fretboard(verified), truth)
            result["chord_aware_tab_f1"] = note_f1(assign_guitar_tab(verified, decoded), truth)
        result["stage_runtime_seconds"] = timings
        return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=12)
    parser.add_argument("--skip-tabs", action="store_true")
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    fixtures = json.loads(Path(__file__).with_name("fixtures").joinpath("songs.json").read_text(encoding="utf-8-sig"))
    results = []
    for case in fixtures[:args.limit]:
        item = run(case, args.skip_tabs)
        results.append(item)
        print(json.dumps(item), flush=True)
    from statistics import mean
    summary = {}
    if results:
        for key in results[0]:
            if key == "id":
                continue
            values = [row[key] for row in results]
            if isinstance(values[0], dict):
                summary[key] = {metric: mean(value[metric] for value in values) for metric in values[0]}
            elif isinstance(values[0], str):
                summary[key] = {value: values.count(value) for value in sorted(set(values))}
            else:
                summary[key] = mean(values)
    if args.report:
        args.report.write_text(json.dumps({"dataset": "Synthetic isolated stems", "results": results,
                                          "macro_average": summary}, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
