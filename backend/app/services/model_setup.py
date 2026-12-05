"""On-demand Demucs model prefetch with a small status surface for the UI."""
import logging
import threading
import time

from app.config import settings

logger = logging.getLogger(__name__)
_lock = threading.Lock()
_state = {"status": "idle", "stage": "", "started_at": None, "finished_at": None, "error": None}


def get_prefetch_status():
    with _lock:
        return dict(_state)


def _prefetch():
    with _lock:
        _state.update(status="running", stage="Loading the separation model (first download can take a few minutes)",
                      started_at=time.time(), finished_at=None, error=None)
    try:
        from demucs.pretrained import get_model
        get_model(settings.demucs_model)
    except Exception as exc:
        logger.exception("model_prefetch_failed model=%s", settings.demucs_model)
        with _lock:
            _state.update(status="failed", stage="Model setup failed", finished_at=time.time(), error=str(exc))
        return
    with _lock:
        _state.update(status="ready", stage="Separation model is ready", finished_at=time.time(), error=None)
    logger.info("model_prefetch_complete model=%s", settings.demucs_model)


def start_prefetch():
    with _lock:
        if _state["status"] == "running":
            return dict(_state)
        _state.update(status="running", stage="Starting model setup", error=None)
    threading.Thread(target=_prefetch, name="model-prefetch", daemon=True).start()
    return get_prefetch_status()
