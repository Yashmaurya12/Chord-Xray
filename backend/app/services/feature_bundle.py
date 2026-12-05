"""Versioned, rebuildable audio features used by downstream analysis stages."""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
from pathlib import Path
from typing import Any

import numpy as np

FEATURE_SCHEMA_VERSION = 1
FEATURE_NAME = "music-features"
SAMPLE_RATE = 22050
HOP_LENGTH = 512


def _canonical(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8")


def grid_document(grid: Any) -> dict[str, Any]:
    if isinstance(grid, dict):
        beats, bars, meter = grid.get("beats", []), grid.get("bars", []), grid.get("meter")
    else:
        beats, bars, meter = grid.beats, grid.bars, grid.meter
    return {"beats": [round(float(value), 3) for value in beats],
            "bars": [round(float(value), 3) for value in bars], "meter": int(meter)}


def grid_hash(grid: Any) -> str:
    return hashlib.sha256(_canonical(grid_document(grid))).hexdigest()


def _file_hash(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def feature_key(audio_hash: str, grid: Any, guitar_stem: Path) -> tuple[str, str, str]:
    current_grid_hash = grid_hash(grid)
    stem_hash = _file_hash(guitar_stem)
    key = hashlib.sha256(_canonical({
        "schemaVersion": FEATURE_SCHEMA_VERSION,
        "audioHash": audio_hash,
        "gridHash": current_grid_hash,
        "guitarStemHash": stem_hash,
    })).hexdigest()
    return key, current_grid_hash, stem_hash


def _mean_slices(features: np.ndarray, edges: list[float]) -> np.ndarray:
    values = np.asarray(features, dtype=float)
    if values.ndim == 1:
        values = values[:, None]
    rows = []
    for start, end in zip(edges, edges[1:]):
        left = min(max(0, int(float(start) * SAMPLE_RATE / HOP_LENGTH)), max(0, len(values) - 1))
        right = min(len(values), max(left + 1, int(float(end) * SAMPLE_RATE / HOP_LENGTH)))
        rows.append(values[left:right].mean(axis=0) if len(values) else np.zeros(values.shape[1]))
    return np.nan_to_num(np.asarray(rows, dtype=float), nan=0.0, posinf=0.0, neginf=0.0)


def build_feature_bundle(audio_hash: str, rhythm: Any, duration_sec: float, frame_chroma: np.ndarray,
                         frame_energy: np.ndarray, guitar_stem: Path) -> dict[str, Any]:
    """Fold frame features over beat/bar boundaries and attach onset evidence."""
    grid = grid_document(rhythm)
    key, current_grid_hash, stem_hash = feature_key(audio_hash, grid, guitar_stem)
    beat_edges = sorted({0.0, round(float(duration_sec), 3), *[time for time in grid["beats"]
                                                               if 0 < time < duration_sec]})
    bar_edges = grid["bars"]
    beat_chroma = _mean_slices(frame_chroma, beat_edges)
    bar_chroma = _mean_slices(frame_chroma, bar_edges)
    bar_energy = _mean_slices(np.asarray(frame_energy, dtype=float).reshape(-1), bar_edges)[:, 0]
    onset_times = [round(float(time), 4) for time in rhythm.onsets]
    raw_strengths = getattr(rhythm, "onset_strengths", None)
    onset_strengths = list(raw_strengths) if raw_strengths is not None else []
    if len(onset_strengths) != len(onset_times):
        onset_strengths = [0.0] * len(onset_times)
    return {
        "schemaVersion": FEATURE_SCHEMA_VERSION,
        "featureName": FEATURE_NAME,
        "featureKey": key,
        "audioHash": audio_hash,
        "gridHash": current_grid_hash,
        "guitarStemHash": stem_hash,
        "sampleRate": SAMPLE_RATE,
        "hopLength": HOP_LENGTH,
        "grid": grid,
        "beatSynchronousChroma": {
            "boundariesSec": beat_edges,
            "vectors": np.round(beat_chroma, 6).tolist(),
        },
        "barChroma": np.round(bar_chroma, 6).tolist(),
        "barEnergy": {
            "startsSec": bar_edges[:-1],
            "values": np.round(bar_energy, 6).tolist(),
        },
        "guitarOnsets": {
            "timesSec": onset_times,
            "strengths": [round(float(value), 6) for value in onset_strengths],
        },
    }


def _feature_path(track_dir: Path, key: str) -> Path:
    return track_dir / "features" / f"v{FEATURE_SCHEMA_VERSION}" / f"{key}.json"


def load_feature_bundle(track_dir: Path, audio_hash: str, grid: Any, guitar_stem: Path) -> dict[str, Any] | None:
    key, current_grid_hash, stem_hash = feature_key(audio_hash, grid, guitar_stem)
    target = _feature_path(track_dir, key)
    try:
        if not target.is_file() or target.stat().st_size > 16 * 1024 * 1024:
            return None
        value = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if (value.get("schemaVersion") != FEATURE_SCHEMA_VERSION or value.get("featureName") != FEATURE_NAME
            or value.get("featureKey") != key or value.get("audioHash") != audio_hash
            or value.get("gridHash") != current_grid_hash or value.get("guitarStemHash") != stem_hash):
        return None
    return value


def write_feature_bundle(track_dir: Path, bundle: dict[str, Any]) -> Path:
    if (bundle.get("schemaVersion") != FEATURE_SCHEMA_VERSION or bundle.get("featureName") != FEATURE_NAME
            or not isinstance(bundle.get("featureKey"), str)
            or not isinstance(bundle.get("audioHash"), str)):
        raise ValueError("Invalid music feature bundle")
    target = _feature_path(track_dir, bundle["featureKey"])
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=f".{bundle['featureKey']}.", suffix=".tmp", dir=target.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(bundle, handle, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(name, target)
    finally:
        try:
            os.unlink(name)
        except FileNotFoundError:
            pass
    return target
