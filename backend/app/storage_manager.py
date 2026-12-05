"""Local track storage listing and bounded cache cleanup."""
import logging
import json
import os
import shutil
import tempfile
import time
from pathlib import Path

from app.config import settings

logger = logging.getLogger(__name__)


def _track_dirs():
    return [folder for folder in settings.cache_dir.iterdir()
            if folder.is_dir() and not folder.name.startswith("_") and (folder / "analysis.json").is_file()]


def _size(folder: Path):
    return sum(item.stat().st_size for item in folder.rglob("*") if item.is_file())


def write_base_provenance(track_dir: Path, *, legacy=False):
    """Write cache history beside analysis.json, never inside or over the analysis."""
    marker = track_dir / "base-provenance.json"
    if marker.is_file() and legacy:
        return
    value = {
        "schemaVersion": 1,
        "kind": "legacy-base" if legacy else "base-v1",
        "gridEditHistory": "unknown" if legacy else "none",
        "reason": ("Analysis predates immutable derived results; prior grid edits were not recorded."
                   if legacy else "Created by the immutable-base analysis worker."),
    }
    track_dir.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=".base-provenance.", suffix=".tmp", dir=track_dir)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(value, handle, ensure_ascii=False, separators=(",", ":"))
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(name, marker)
        if legacy:
            analysis = track_dir / "analysis.json"
            if analysis.is_file():
                stamp = analysis.stat().st_mtime
                os.utime(marker, (stamp, stamp))
    finally:
        try:
            os.unlink(name)
        except FileNotFoundError:
            pass


def mark_legacy_cache_bases():
    """Mark pre-overlay cache entries with unknown history; leave analysis bytes untouched."""
    marked = []
    for folder in _track_dirs():
        if (folder / "base-provenance.json").is_file():
            continue
        write_base_provenance(folder, legacy=True)
        marked.append(folder.name)
    if marked:
        logger.info("legacy_analysis_bases_marked count=%s track_ids=%s", len(marked), marked)
    return marked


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
        try:
            provenance = json.loads((folder / "base-provenance.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            provenance = {"kind": "legacy-base", "gridEditHistory": "unknown"}
        updated = max((file.stat().st_mtime for file in folder.rglob("*") if file.is_file()),
                      default=folder.stat().st_mtime)
        tracks.append({"track_id": folder.name, "title": meta.get("title", folder.name),
                       "duration_sec": meta.get("duration_sec"), "size_bytes": _size(folder),
                       "updated_at": updated, "active": folder.name in active,
                       "analysis_status": provenance.get("kind"),
                       "grid_edit_history": provenance.get("gridEditHistory")})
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
