"""Compare CREMA input modes on cached real songs with online references.

Run from backend with ``python -m evaluation.cached_real_chord_sweep``.
How to Save a Life bars 21–32 come from GrooveSheet's full-mix chart:
https://www.groovesheet.net/explore/how-to-save-a-life-the-fray-85f650b2/chords
Zaalima's chord inventory comes from its 2:52 video listing:
https://chordu.com/artist-chords-harshdeep-arijit-singh
Perfect's core chord inventory comes from its official-video chord analysis:
https://www.mazmazika.com/chordanalyzer/ed-sheeran-songs/perfect-chords
"""
import json
from pathlib import Path

import librosa

from app.config import settings
from app.services.harmony import decode_harmony


TRACK_ID = "3c6f9110ff68a73eec3012c9d9f58047976bc393e8c185fe78d1320e384245f4"
ZAALIMA_ID = "da7a30ffc4e5d29adfe3b2e76567f543034ead438b0ced55ee41866dc0439f21"
PERFECT_ID = "3269f1360b8d434c6f442aeb62cd0bd1b731169ddc7c460b1220e70132420ae9"
REFERENCE_BARS = [
    ["Bb"], ["Bb"], ["Eb"], ["F"], ["Gm"], ["Bb", "F"],
    ["Eb"], ["F"], ["Gm"], ["Bb", "F"], ["Bb"], ["Bb"],
]
SIMPLIFY = {"Gm7": "Gm", "F7": "F", "Ebmaj7": "Eb", "F/A": "F", "Bb/D": "Bb", "Dm/A": "Dm"}


def score(events, offset_seconds=0.0):
    correct_root = correct_exact = duration = 0.0
    for offset, expected_in_bar in enumerate(REFERENCE_BARS):
        bar_index = 20 + offset
        # GrooveSheet gives this recording at 120 BPM in 4/4, so each
        # reference bar spans two seconds from the beginning of the track.
        start, end = (bar_index * 2.0 + offset_seconds,
                      (bar_index + 1) * 2.0 + offset_seconds)
        segments = [(start + (end - start) * part / len(expected_in_bar),
                     start + (end - start) * (part + 1) / len(expected_in_bar), expected)
                    for part, expected in enumerate(expected_in_bar)]
        for low, high, expected in segments:
            duration += high - low
            canonical = SIMPLIFY.get(expected, expected)
            for event in events:
                overlap = max(0.0, min(high, event.end_sec) - max(low, event.start_sec))
                if overlap:
                    predicted = SIMPLIFY.get(event.symbol, event.symbol)
                    predicted_root = predicted[:2] if predicted[1:2] in ("#", "b") else predicted[:1]
                    expected_root = canonical[:2] if canonical[1:2] in ("#", "b") else canonical[:1]
                    correct_root += overlap * (predicted_root == expected_root)
                    correct_exact += overlap * (predicted == canonical)
    return {"root_accuracy": round(correct_root / duration, 4),
            "root_quality_accuracy": round(correct_exact / duration, 4)}


def main():
    cache_root = Path(__file__).resolve().parents[1] / "app" / "storage" / "cache"
    output = []
    for track_id in (TRACK_ID, ZAALIMA_ID, PERFECT_ID):
        cache = cache_root / track_id
        analysis = json.loads((cache / "analysis.json").read_text(encoding="utf-8-sig"))
        guitar, _ = librosa.load(cache / "_demucs" / "htdemucs" / "source" / "other.wav",
                                 sr=44100, mono=True)
        bass, _ = librosa.load(cache / "_demucs" / "htdemucs" / "source" / "bass.wav",
                               sr=44100, mono=True)
        source, _ = librosa.load(cache / "source.wav", sr=44100, mono=True)
        results = []
        settings.neural_chord_weight = 1.0
        modes = (("accompaniment stem", None, True), ("full mix", source, False),
                 ("full mix + stem", source, True))
        for model_input, neural_audio, combine_stem in modes:
            key, events = decode_harmony(
                guitar, bass, analysis["beats"], analysis["meta"]["duration_sec"],
                analysis["meta"].get("reference_cents", 0.0),
                bars=analysis.get("bar_boundaries"), meter=4, neural_audio=neural_audio,
                combine_stem_neural=combine_stem,
            )
            if track_id == TRACK_ID:
                offsets = [step / 4 for step in range(-32, 33)]
                offset, metrics = max(((offset, score(events, offset)) for offset in offsets),
                                      key=lambda item: item[1]["root_quality_accuracy"])
                metrics["reference_offset_seconds"] = offset
            elif track_id == ZAALIMA_ID:
                expected = {"A", "Bm", "D", "E", "F#m"}
                simplify = {"Amaj7": "A", "Bm7": "Bm", "Dmaj7": "D", "F#m7": "F#m"}
                total = sum(event.end_sec - event.start_sec for event in events
                            if event.symbol != "N.C.")
                matched = sum(event.end_sec - event.start_sec for event in events
                              if simplify.get(event.symbol, event.symbol) in expected)
                metrics = {"listed_chord_vocabulary_precision": round(matched / max(total, 1e-9), 4)}
            else:
                expected = {"Ab", "Fm", "Db", "Eb"}
                simplify = {"Ab7": "Ab", "Abmaj7": "Ab", "Fm7": "Fm", "Dbsus2": "Db",
                            "Ebsus4": "Eb", "Eb7": "Eb"}
                total = sum(event.end_sec - event.start_sec for event in events
                            if event.symbol != "N.C.")
                matched = sum(event.end_sec - event.start_sec for event in events
                              if simplify.get(event.symbol, event.symbol) in expected)
                metrics = {"core_chord_vocabulary_precision": round(matched / max(total, 1e-9), 4)}
            results.append({"model_input": model_input, "key": key, **metrics})
        output.append({"track": analysis["meta"]["title"],
                       "reference_scope": ("timed bars 21-32" if track_id == TRACK_ID
                                           else "listed chord vocabulary only"),
                       "results": results})
    report = {"dataset": "Cached real recordings with online chord references",
              "results": output}
    rendered = json.dumps(report, indent=2)
    print(rendered)
    (Path(__file__).with_name("real-cached-chord-results.json")).write_text(
        rendered, encoding="utf-8")


if __name__ == "__main__":
    main()
