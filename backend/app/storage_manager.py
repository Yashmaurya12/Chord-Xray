"""Local track storage listing and bounded cache cleanup."""
import logging
import shutil
import time
from pathlib import Path

from app.config import settings

logger = logging.getLogger(__name__)


def _track_dirs():
    return [folder for folder in settings.cache_dir.iterdir()
            if folder.is_dir() and not folder.name.startswith("_") and (folder / "analysis.json").is_file()]


def _size(folder: Path):
    return sum(item.stat().st_size for item in folder.rglob("*") if item.is_file())


def list_storage(active_ids=()):
    active = set(active_ids)
    tracks = []
    for folder in _track_dirs():
        analysis_path = folder / "analysis.json"
        try:
            import json
            data = json.loads(analysis_path.read_text(encoding="utf-8"))
            meta = data.get("meta", {})
        except (OSError, ValueError):
            meta = {}
        updated = max((file.stat().st_mtime for file in folder.rglob("*") if file.is_file()),
                      default=folder.stat().st_mtime)
        tracks.append({"track_id": folder.name, "title": meta.get("title", folder.name),
                       "duration_sec": meta.get("duration_sec"), "size_bytes": _size(folder),
                       "updated_at": updated, "active": folder.name in active})
    tracks.sort(key=lambda item: item["updated_at"], reverse=True)
    return {"tracks": tracks, "total_bytes": sum(item["size_bytes"] for item in tracks),
            "max_gb": settings.cache_max_gb, "max_age_days": settings.cache_max_age_days}


def evict_cache(active_ids=(), *, now=None):
    """Remove oldest inactive completed track folders beyond configured bounds."""
    now = time.time() if now is None else now
    active = set(active_ids)
    candidates = []
    for folder in _track_dirs():
        if folder.name in active:
            continue
        updated = max((file.stat().st_mtime for file in folder.rglob("*") if file.is_file()),
                      default=folder.stat().st_mtime)
        candidates.append((updated, folder, _size(folder)))
    candidates.sort()
    total = sum(size for _, _, size in candidates)
    limit = max(0, settings.cache_max_gb) * (1024 ** 3)
    age_limit = max(0, settings.cache_max_age_days) * 86400
    removed = []
    for updated, folder, size in candidates:
        expired = age_limit == 0 or now - updated > age_limit
        over_limit = total > limit
        if not expired and not over_limit:
            continue
        shutil.rmtree(folder)
        total -= size
        removed.append({"track_id": folder.name, "size_bytes": size, "reason": "age" if expired else "size"})
    if removed:
        logger.info("cache_eviction_complete removed=%s remaining_bytes=%s", len(removed), total)
    return {"removed": removed, "remaining_bytes": max(0, total)}


def delete_track(track_id: str, active_ids=()):
    folder = settings.cache_dir / track_id
    if track_id in set(active_ids):
        raise ValueError("This track is still being analyzed.")
    if not folder.is_dir() or folder.parent.resolve() != settings.cache_dir.resolve():
        return False
    shutil.rmtree(folder)
    return True
