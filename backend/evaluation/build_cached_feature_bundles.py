"""Build versioned feature sidecars from cached tracks without changing analysis.json."""
import hashlib
import json
from pathlib import Path

import librosa

from app.config import settings
from app.schemas.track import TrackAnalysis
from app.services.feature_bundle import build_feature_bundle, write_feature_bundle
from app.services.rhythm import HOP, SR, Rhythm, detect_onsets_with_strength


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def build_cached_features(cache_dir: Path | None = None) -> dict[str, int]:
    cache_dir = cache_dir or settings.cache_dir
    counts = {"built": 0, "skipped": 0, "errors": 0}
    for track_dir in sorted(cache_dir.iterdir()):
        analysis_path = track_dir / "analysis.json"
        if not track_dir.is_dir() or not analysis_path.is_file():
            continue
        try:
            before = _sha256(analysis_path)
            analysis = TrackAnalysis.model_validate_json(analysis_path.read_text(encoding="utf-8"))
            if analysis.track_id != track_dir.name:
                raise ValueError("Track ID does not match the cache folder")
            stems_dir = track_dir / "stems"
            guitar_stem = next((path for path in (stems_dir / "guitar.mp3", stems_dir / "other.mp3")
                                if path.is_file()), None)
            if guitar_stem is None or not analysis.beats or len(analysis.bar_boundaries or []) < 2:
                counts["skipped"] += 1
                print(f"SKIP {track_dir.name}: missing guitar stem or beat/bar grid")
                continue

            guitar, _ = librosa.load(str(guitar_stem), sr=SR, mono=True)
            cents = float(analysis.meta.reference_cents or 0) / 100
            chroma = librosa.feature.chroma_cqt(y=guitar, sr=SR, hop_length=HOP, tuning=cents).T
            energy = librosa.feature.rms(y=guitar, hop_length=HOP)[0]
            onset_times, onset_strengths = detect_onsets_with_strength(guitar)
            meter = int(analysis.meta.time_signature.split("/")[0])
            arrangement = analysis.arrangement or {}
            strumming = arrangement.get("strumming") or {}
            rhythm = Rhythm(
                bpm=analysis.meta.bpm,
                beats=analysis.beats,
                bars=analysis.bar_boundaries or [],
                meter=meter,
                onsets=onset_times.round(4).tolist(),
                pattern=strumming.get("pattern", ""),
                pattern_confidence=float(arrangement.get("confidence", 0)),
                onset_strengths=onset_strengths.round(6).tolist(),
            )
            bundle = build_feature_bundle(analysis.track_id, rhythm, analysis.meta.duration_sec,
                                          chroma, energy, guitar_stem)
            write_feature_bundle(track_dir, bundle)
            if _sha256(analysis_path) != before:
                raise RuntimeError("Base analysis changed while writing its feature sidecar")
            counts["built"] += 1
            print(f"BUILT {track_dir.name}: {bundle['featureKey'][:12]}")
        except Exception as exc:
            counts["errors"] += 1
            print(f"ERROR {track_dir.name}: {type(exc).__name__}: {exc}")
    return counts


if __name__ == "__main__":
    summary = build_cached_features()
    print(json.dumps(summary, sort_keys=True))
    if summary["errors"]:
        raise SystemExit(1)
