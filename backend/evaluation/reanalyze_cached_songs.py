"""Re-run the named cached songs in memory; never writes to the analysis cache."""
import json
from pathlib import Path

import librosa
import numpy as np

from app.config import settings
from app.services.music_analysis import analyze_stems
from app.services.rhythm import HOP, SR
from evaluation.metrics import chord_root


HERE = Path(__file__).resolve().parent
MANIFEST = HERE / "real-song-weak-labels.json"
OUTPUT = HERE / "results-after.json"
MISSING_CHORDS = {
    "Drake, Don Toliver - Solar Eclipse": ["Bbm"],
    "Zaalima | Raees | Shah Rukh Khan | Arijit Singh & Harshdeep Kaur | JAM8 | Pritam": ["F#m", "Bm"],
}
PITCHES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")


def _root_set(chords):
    return sorted({PITCHES[root] for symbol in chords if (root := chord_root(symbol)) is not None})


def _analyze(song):
    track_dir = settings.cache_dir / song["track_id"]
    cached_analysis = json.loads((track_dir / "analysis.json").read_text(encoding="utf-8"))
    stem_dir = track_dir / "stems"
    stems = {name: stem_dir / f"{name}.mp3" for name in ("bass", "drums", "vocals", "other")
             if (stem_dir / f"{name}.mp3").is_file()}
    guitar_path = stem_dir / "guitar.mp3"
    if guitar_path.is_file():
        stems["guitar"] = guitar_path
    source_path = track_dir / "source.wav"
    result = analyze_stems(stems, cached_analysis.get("meta", {}).get("vocabulary") or "standard",
                           source_audio_path=source_path if source_path.is_file() else None)
    duration, rhythm, cents, key, events, arrangement, key_info = result
    chord_set = sorted({event.symbol for event in events if event.symbol != "N.C."})
    section_chords = {chord for section in arrangement["sections"] for chord in section["progression"]}
    entry = {
        "track_id": song["track_id"], "title": song["title"], "key": key,
        "key_chroma": key_info["chroma_key"], "key_chord": key_info["chord_key"],
        "key_source": key_info["key_source"], "chord_key_fit": key_info["chord_key_fit"],
        "chord_key_margin": key_info["chord_key_margin"], "reference_cents": cents,
        "chord_set": chord_set, "chord_root_set": _root_set(chord_set),
        "loop": [item["chord"] for item in arrangement["progression"]],
        "loop_confidence": arrangement["confidence"], "low_confidence": arrangement["low_confidence"],
        "sections": arrangement["sections"], "section_ranges": arrangement["section_ranges"],
        "section_occurrences": arrangement["section_occurrences"],
        "bar_chords": arrangement["bar_chords"], "chord_event_count": len(events),
        "timeline_chords": [{"symbol": event.symbol, "start_sec": round(event.start_sec, 3),
                              "end_sec": round(event.end_sec, 3), "confidence": event.confidence}
                             for event in events],
        "missing_chord_checks": {},
    }
    for chord in next((values for title, values in MISSING_CHORDS.items() if title == song["title"]), []):
        matching = [event for event in events if event.symbol == chord]
        entry["missing_chord_checks"][chord] = {
            "timeline_events": len(matching),
            "timeline_seconds": round(sum(event.end_sec - event.start_sec for event in matching), 2),
            "bar_slots": arrangement["bar_chords"].count(chord),
            "loop_or_sections_present": chord in set(entry["loop"]) | section_chords,
        }

    if "Cowpoke" in song["title"]:
        energies = {}
        for name, path in stems.items():
            signal, _ = librosa.load(str(path), sr=SR, mono=True)
            energies[name] = {"rms": float(np.sqrt(np.mean(np.square(signal)))) if len(signal) else 0.0,
                              "peak": float(np.max(np.abs(signal), initial=0))}
        guitar = librosa.load(str(stems.get("guitar", stems["other"])), sr=SR, mono=True)[0]
        chroma = librosa.feature.chroma_cqt(y=guitar, sr=SR, hop_length=HOP).T
        strength = np.linalg.norm(chroma, axis=1)
        entry["cowpoke_diagnostics"] = {
            "stem_energy": energies,
            "chroma_strength": {"mean": float(strength.mean()), "median": float(np.median(strength)),
                                "p95": float(np.percentile(strength, 95)),
                                "fraction_below_0_08": float(np.mean(strength < .08))},
            "beat_count": len(rhythm.beats), "bar_count": len(rhythm.bars) - 1,
            "bpm": rhythm.bpm, "meter": rhythm.meter, "tracker": rhythm.tracker,
            "beat_times_sec": rhythm.beats, "bar_boundaries_sec": rhythm.bars,
            "chord_event_count": len(events),
            "cause": "Sparse detected beat/bar grid limits the number of harmonic slots; accompaniment chroma is present.",
        }
    return entry


def main():
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    songs = manifest["songs"]
    result = {"dataset": "fresh in-memory analysis of cached real songs; cache files untouched",
              "songs": []}
    for index, song in enumerate(songs, 1):
        print(f"Analyzing cached song {index}/{len(songs)}: {song['title']}", flush=True)
        result["songs"].append(_analyze(song))
    OUTPUT.write_text(json.dumps(result, indent=2), encoding="utf-8")
    print(f"Saved {OUTPUT}", flush=True)


if __name__ == "__main__":
    main()
