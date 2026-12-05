"""Loader for user-supplied, normalized audio annotation manifests.

Dataset manifests keep audio local; this module never downloads or redistributes it.
"""
import json
from pathlib import Path


def load_manifest(path: str | Path, require_labels: bool = True) -> list[dict]:
    manifest_path = Path(path).expanduser().resolve()
    data = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    songs = data.get("songs") if isinstance(data, dict) else data
    if not isinstance(songs, list):
        raise ValueError("Manifest must be a list of songs or an object with a 'songs' list")
    validated = []
    ids = set()
    for index, item in enumerate(songs):
        if not isinstance(item, dict):
            raise ValueError(f"Song {index + 1} must be an object")
        song_id = item.get("id")
        audio = item.get("audio")
        if not isinstance(song_id, str) or not song_id.strip() or song_id in ids:
            raise ValueError(f"Song {index + 1} needs a unique non-empty id")
        if not isinstance(audio, str) or not audio.strip():
            raise ValueError(f"Song '{song_id}' needs a relative audio path")
        audio_path = (manifest_path.parent / audio).resolve()
        if not audio_path.is_file():
            raise ValueError(f"Audio file for '{song_id}' does not exist: {audio_path}")
        for field in ("chords", "beats", "downbeats"):
            if field in item and not isinstance(item[field], list):
                raise ValueError(f"'{field}' for '{song_id}' must be a list")
        if "meter" in item and item["meter"] not in (3, 4):
            raise ValueError(f"'meter' for '{song_id}' must be 3 or 4")
        if require_labels and not any(field in item for field in ("chords", "beats", "downbeats", "meter", "notes", "loop")):
            raise ValueError(f"Song '{song_id}' has no labels")
        normalized = {**item, "audio_path": audio_path}
        validated.append(normalized)
        ids.add(song_id)
    return validated
