import numpy as np

from app.config import settings
from app.services.feature_bundle import build_feature_bundle, load_feature_bundle, write_feature_bundle
from app.services.rhythm import Rhythm
from app.storage_manager import evict_cache, list_storage


def test_feature_bundle_is_versioned_grid_and_stem_keyed_and_atomic(tmp_path):
    track_dir = tmp_path / ("a" * 64)
    stem = track_dir / "stems" / "guitar.mp3"
    stem.parent.mkdir(parents=True)
    stem.write_bytes(b"cached-guitar-stem")
    rhythm = Rhythm(bpm=120, beats=[0, 1, 2], bars=[0, 2, 4], meter=4,
                    onsets=[.1, .8], pattern="D - D U - U D U", pattern_confidence=.8,
                    onset_strengths=[.4, .9])
    chroma = np.tile(np.arange(12, dtype=float), (400, 1))
    energy = np.linspace(0, 1, 400)

    bundle = build_feature_bundle("a" * 64, rhythm, 4, chroma, energy, stem)
    path = write_feature_bundle(track_dir, bundle)
    loaded = load_feature_bundle(track_dir, "a" * 64, rhythm, stem)

    assert path.is_file()
    assert bundle["schemaVersion"] == 1
    assert bundle["featureName"] == "music-features"
    assert bundle["beatSynchronousChroma"]["vectors"]
    assert len(bundle["barEnergy"]["values"]) == 2
    assert bundle["guitarOnsets"] == {"timesSec": [.1, .8], "strengths": [.4, .9]}
    assert loaded == bundle

    changed_grid = {"beats": [0, 1.1, 2], "bars": [0, 2, 4], "meter": 4}
    assert load_feature_bundle(track_dir, "a" * 64, changed_grid, stem) is None
    stem.write_bytes(b"updated-guitar-stem")
    assert load_feature_bundle(track_dir, "a" * 64, rhythm, stem) is None


def test_feature_bundle_contributes_to_track_storage_and_is_removed_by_eviction(tmp_path, monkeypatch):
    cache = tmp_path / "cache"
    track_dir = cache / ("b" * 64)
    feature_path = track_dir / "features" / "v1" / "feature.json"
    feature_path.parent.mkdir(parents=True)
    (track_dir / "analysis.json").write_text('{"meta":{"title":"Track with features"}}', encoding="utf-8")
    feature_path.write_text('{"featureName":"music-features"}', encoding="utf-8")
    monkeypatch.setattr(settings, "cache_dir", cache)
    monkeypatch.setattr(settings, "cache_max_age_days", 10)
    monkeypatch.setattr(settings, "cache_max_gb", 100)

    feature_size = feature_path.stat().st_size
    stored = list_storage()
    removed = evict_cache(now=feature_path.stat().st_mtime + 11 * 86400)

    assert stored["tracks"][0]["size_bytes"] >= feature_size
    assert removed["removed"][0]["track_id"] == "b" * 64
    assert not feature_path.exists()
