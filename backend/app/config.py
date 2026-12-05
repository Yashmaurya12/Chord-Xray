import logging
import os
from pathlib import Path
import shutil
from typing import List
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """Application configuration loaded from environment variables."""

    app_name: str = "Chord X-Ray API"
    storage_dir: Path = Path(__file__).resolve().parent / "storage"
    cache_dir: Path = Path(__file__).resolve().parent / "storage" / "cache"
    chord_vocabulary: str = "standard"
    arrangement_review_url: str = ""
    arrangement_review_token: str = ""
    demucs_model: str = "htdemucs"
    device: str = "auto"
    sample_rate: int = 44100
    max_upload_mb: int = 100
    cache_max_gb: float = 10.0
    cache_max_age_days: int = 90
    queue_concurrency: int = 1
    prefetch_model_on_start: bool = True
    cors_origins: str = "http://localhost:3000,http://127.0.0.1:3000"

    @property
    def cors_origin_list(self) -> List[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]

    class Config:
        env_prefix = "CHORD_XRAY_"


settings = Settings()
settings.storage_dir.mkdir(parents=True, exist_ok=True)
settings.cache_dir.mkdir(parents=True, exist_ok=True)
_REQUESTED_DEVICE = settings.device

logger = logging.getLogger(__name__)


def select_device() -> str:
    """Resolve auto to the best available PyTorch device, safely falling back."""
    requested = _REQUESTED_DEVICE.strip().lower()
    if requested != "auto":
        if requested == "cuda":
            try:
                import torch
                if torch.cuda.is_available():
                    logger.info("compute_device_selected device=cuda requested=%s", requested)
                    return "cuda"
            except Exception:
                pass
            logger.warning("compute_device_unavailable requested=cuda fallback=cpu")
            return "cpu"
        if requested == "mps":
            try:
                import torch
                if torch.backends.mps.is_available():
                    logger.info("compute_device_selected device=mps requested=%s", requested)
                    return "mps"
            except Exception:
                pass
            logger.warning("compute_device_unavailable requested=mps fallback=cpu")
            return "cpu"
        logger.info("compute_device_selected device=%s requested=%s", requested, requested)
        return requested
    try:
        import torch
        if torch.cuda.is_available():
            device = "cuda"
        elif hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
            device = "mps"
        else:
            device = "cpu"
    except Exception as exc:
        logger.warning("compute_device_detection_failed fallback=cpu reason=%s", exc)
        device = "cpu"
    logger.info("compute_device_selected device=%s requested=auto", device)
    return device


def configure_device() -> str:
    settings.device = select_device()
    return settings.device


def dependency_status() -> dict:
    ffmpeg = shutil.which("ffmpeg")
    try:
        import importlib.util
        has_yt_dlp = importlib.util.find_spec("yt_dlp") is not None
        has_demucs = importlib.util.find_spec("demucs") is not None
        has_basic_pitch = importlib.util.find_spec("basic_pitch") is not None
    except (ImportError, ValueError):
        has_yt_dlp = has_demucs = has_basic_pitch = False
    checkpoints = list((settings.storage_dir / "torch" / "hub" / "checkpoints").glob("*.th"))
    try:
        import torch
        checkpoint_dir = Path(torch.hub.get_dir()) / "checkpoints"
        if checkpoint_dir.exists():
            checkpoints.extend(checkpoint_dir.glob("*.th"))
    except Exception:
        pass
    disk = shutil.disk_usage(settings.storage_dir)

    def check(ok, fix):
        return {"available": bool(ok), "status": "ready" if ok else "needs_setup", "fix": None if ok else fix}

    from app.services.model_setup import get_prefetch_status
    return {
        "ffmpeg": check(ffmpeg, "Install FFmpeg and make sure ffmpeg is available on PATH."),
        "yt_dlp": check(has_yt_dlp, "Install backend packages with: pip install -r requirements.txt."),
        "demucs": check(has_demucs, "Install backend packages with: pip install -r requirements.txt."),
        "demucs_weights": check(bool(checkpoints), "Start one analysis with internet access or use Prefetch model in setup."),
        "prefetch": get_prefetch_status(),
        "basic_pitch": check(has_basic_pitch, "Install backend packages with: pip install -r requirements.txt."),
        "device": {"selected": settings.device, "requested": os.getenv("CHORD_XRAY_DEVICE", _REQUESTED_DEVICE)},
        "disk": {"free_bytes": disk.free, "total_bytes": disk.total,
                 "free_gb": round(disk.free / (1024 ** 3), 2)},
        "demo": {"available": True, "path": "/studio/demo", "kind": "browser-synthesized"},
    }
