"""Optional ONNX chord-posterior adapter; absence or failure is a safe no-op."""
import json
import logging
from functools import lru_cache
from pathlib import Path

import numpy as np

logger = logging.getLogger(__name__)


@lru_cache(maxsize=2)
def _session(model_path: str):
    import onnxruntime as ort
    return ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])


def neural_posteriors(features: np.ndarray, model_path: Path | None,
                      labels_path: Path | None):
    """Return frame-aligned posterior logits and class labels, or None on fallback."""
    if not model_path or not labels_path or not Path(model_path).is_file() or not Path(labels_path).is_file():
        return None
    try:
        payload = json.loads(Path(labels_path).read_text(encoding="utf-8"))
        labels = payload["labels"] if isinstance(payload, dict) else payload
        if not isinstance(labels, list) or not labels:
            raise ValueError("labels file must contain a non-empty string list")
        session = _session(str(Path(model_path).resolve()))
        input_info = session.get_inputs()[0]
        values = np.asarray(features, dtype=np.float32)
        if len(input_info.shape) == 3:
            values = values[None, :, :]
        output = np.asarray(session.run(None, {input_info.name: values})[0], dtype=np.float32)
        if output.ndim == 3:
            output = output[0]
        if output.ndim != 2 or output.shape[0] != len(features) or output.shape[1] != len(labels):
            raise ValueError("model output must have one chord-posterior row per input frame")
        return output, [str(label) for label in labels]
    except Exception as exc:
        logger.warning("neural_chord_fallback reason=%s", exc)
        return None
