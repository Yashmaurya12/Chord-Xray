"""Full evaluation of locally supplied songs and normalized labels.

Run from backend: python -m evaluation.full_benchmark manifest.json
Use --smoke-only to measure processing without reference labels.
"""
import argparse
import json
import logging
import tempfile
import time
from pathlib import Path

from app.config import settings
from app.services.ingest import normalize_to_wav
from app.services.music_analysis import analyze_stems
from app.services.separator import separate_stems
from evaluation.dataset import load_manifest
from evaluation.metrics import event_f_measure

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
logger = logging.getLogger("chord_xray.evaluation")


def root(symbol):
    if not symbol or symbol == "N.C.":
        return ""
    return symbol[:2] if symbol[1:2] in ("#", "b") else symbol[:1]


def chord_scores(predicted, reference):
    total = root_hits = exact_hits = 0.0
    for truth in reference:
        start, end = float(truth["start"]), float(truth["end"])
        total += max(0, end - start)
        for guess in predicted:
            overlap = max(0, min(end, guess.end_sec) - max(start, guess.start_sec))
            if overlap:
                if root(guess.symbol) == root(truth["symbol"]):
                    root_hits += overlap
                if guess.symbol == truth["symbol"]:
                    exact_hits += overlap
    return {"root_accuracy": root_hits / max(total, 1e-12),
            "root_quality_accuracy": exact_hits / max(total, 1e-12),
            "weighted_chord_symbol_recall": exact_hits / max(total, 1e-12)}


def note_f1(predicted, reference, tolerance=0.05):
    remaining = list(reference)
    hits = 0
    for note in sorted(predicted, key=lambda item: item["start_sec"]):
        eligible = [i for i, truth in enumerate(remaining)
                    if int(truth["midi"]) == int(note["midi"])
                    and abs(float(truth["time"]) - note["start_sec"]) <= tolerance]
        if eligible:
            chosen = min(eligible, key=lambda i: abs(float(remaining[i]["time"]) - note["start_sec"]))
            remaining.pop(chosen)
            hits += 1
    return 2 * hits / max(1, len(predicted) + len(reference))


def evaluate_song(song, smoke_only=False):
    times = {}
    total_start = time.perf_counter()
    with tempfile.TemporaryDirectory(prefix="chord-xray-eval-") as temp:
        work = Path(temp)
        wav = work / "source.wav"
        started = time.perf_counter()
        normalize_to_wav(song["audio_path"], wav, settings.sample_rate)
        times["normalize"] = time.perf_counter() - started
        started = time.perf_counter()
        stems = separate_stems(wav, work / "track")
        times["separation"] = time.perf_counter() - started
        started = time.perf_counter()
        duration, rhythm, cents, key, chords, arrangement, _ = analyze_stems(
            stems, settings.chord_vocabulary, settings.arrangement_review_url,
            settings.arrangement_review_token, wav)
        times["rhythm_chords_arrangement"] = time.perf_counter() - started
        result = {"id": song["id"], "duration_seconds": round(duration, 3),
                  "estimated_bpm": rhythm.bpm, "estimated_meter": rhythm.meter,
                  "key": key, "capo": arrangement["capo"],
                  "progression": [entry["chord"] for entry in arrangement["progression"]],
                  "stage_runtime_seconds": times}
        if not smoke_only:
            if "beats" in song:
                result["beat_f_measure"] = event_f_measure(rhythm.beats, song["beats"])
            if "downbeats" in song:
                result["downbeat_f_measure"] = event_f_measure(rhythm.bars[:-1], song["downbeats"])
            if "meter" in song:
                result["meter_accuracy"] = float(rhythm.meter == song["meter"])
            if "chords" in song:
                result.update(chord_scores(chords, song["chords"]))
            if "loop" in song:
                got = result["progression"]
                expected = song["loop"]
                result["loop_match"] = any(got == expected[offset:] + expected[:offset]
                                            for offset in range(len(expected)))
            if "notes" in song:
                started = time.perf_counter()
                from app.services.transcriber import transcribe_stem
                predicted = transcribe_stem(stems["other"], min_midi=38, max_midi=88)
                times["transcription"] = time.perf_counter() - started
                result["note_onset_pitch_f1"] = note_f1(predicted, song["notes"])
        result["stage_runtime_seconds"] = times
        result["total_runtime_seconds"] = round(time.perf_counter() - total_start, 3)
        logger.info("evaluation_song_complete id=%s metrics=%s runtimes=%s", song["id"],
                    json.dumps({key: value for key, value in result.items() if key not in
                                ("id", "stage_runtime_seconds")}), json.dumps(times))
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--smoke-only", action="store_true",
                        help="Process unlabeled audio and report stage runtimes only")
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    songs = load_manifest(args.manifest, require_labels=not args.smoke_only)
    results = [evaluate_song(song, args.smoke_only) for song in songs]
    report = {"dataset": str(args.manifest), "mode": "smoke" if args.smoke_only else "full",
              "results": results}
    rendered = json.dumps(report, indent=2)
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(rendered, encoding="utf-8")
    print(rendered)


if __name__ == "__main__":
    main()
