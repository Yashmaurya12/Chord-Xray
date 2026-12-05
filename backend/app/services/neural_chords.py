"""Primary CREMA ONNX chord model, with optional user-model compatibility."""
import hashlib
import json
import logging
from functools import lru_cache
from pathlib import Path
from urllib.request import urlopen

import librosa

import numpy as np

logger = logging.getLogger(__name__)
CREMA_MODEL_URL = (
    "https://huggingface.co/thebluescreen/crema-chords-onnx/resolve/"
    "302ae89e3ed7753fc8da9cb08274aff446d8fe47/crema_chords.onnx"
)
CREMA_MODEL_SHA256 = "3222e641f23f668caabb48498d8d4db258216753af8d1da2753da002eb786c1e"
CREMA_SAMPLE_RATE = 44100
CREMA_HOP = 4096
CREMA_QUALITIES = ("7", "aug", "dim", "dim7", "hdim7", "maj", "maj6", "maj7",
                   "min", "min6", "min7", "minmaj7", "sus2", "sus4")
CREMA_ROOTS = tuple(sorted(("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")))
CREMA_LABELS = tuple(sorted(f"{root}:{quality}" for root in CREMA_ROOTS for quality in CREMA_QUALITIES)) + ("N", "X")


@lru_cache(maxsize=2)
def _session(model_path: str):
    import onnxruntime as ort
    return ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])


def _ensure_crema_model(model_path: Path) -> Path:
    """Fetch the small, pinned public model atomically and verify its checksum."""
    model_path = Path(model_path)
    if model_path.is_file():
        return model_path
    model_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = model_path.with_suffix(model_path.suffix + ".part")
    digest = hashlib.sha256()
    try:
        with urlopen(CREMA_MODEL_URL, timeout=45) as response, temporary.open("wb") as target:
            while True:
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
                target.write(chunk)
        if digest.hexdigest() != CREMA_MODEL_SHA256:
            raise ValueError("downloaded CREMA model checksum did not match the pinned model")
        temporary.replace(model_path)
        return model_path
    except Exception:
        temporary.unlink(missing_ok=True)
        raise


def crema_posteriors(audio: np.ndarray, sample_rate: int, model_path: Path):
    """Run CREMA on a mono waveform; return frame probabilities and CREMA labels."""
    try:
        import onnxruntime  # noqa: F401
        model_path = _ensure_crema_model(Path(model_path))
        session = _session(str(model_path.resolve()))
        signal = np.asarray(audio, dtype=np.float32).reshape(-1)
        if sample_rate != CREMA_SAMPLE_RATE:
            signal = librosa.resample(signal, orig_sr=sample_rate, target_sr=CREMA_SAMPLE_RATE)
        if not len(signal):
            raise ValueError("empty audio passed to chord model")
        input_info = session.get_inputs()[0]
        outputs = session.run(None, {input_info.name: signal[None, :]})
        output_names = [item.name for item in session.get_outputs()]
        output_index = next((index for index, name in enumerate(output_names)
                             if "chord_tag" in name.lower()), 0)
        probabilities = np.asarray(outputs[output_index], dtype=np.float32)
        if probabilities.ndim == 3:
            probabilities = probabilities[0]
        if probabilities.ndim != 2 or probabilities.shape[1] != len(CREMA_LABELS):
            raise ValueError("CREMA ONNX chord_tag output must have 170 classes")
        return probabilities, list(CREMA_LABELS), CREMA_HOP / CREMA_SAMPLE_RATE
    except Exception as exc:
        logger.warning("neural_chord_fallback requested=crema_onnx fallback=chroma_viterbi reason=%s", exc)
        return None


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
