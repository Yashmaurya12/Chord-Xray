import os
import logging
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict

from app.config import settings

STEM_NAMES = ("vocals", "other", "bass", "drums")
SIX_STEM_NAMES = ("vocals", "other", "bass", "drums", "guitar", "piano")
SUPPORTED_MODELS = {"htdemucs", "htdemucs_ft", "htdemucs_6s"}
logger = logging.getLogger(__name__)
SEPARATOR_BACKENDS = {}


def register_separator(name, adapter):
    """Register a separator adapter that returns a name-to-Path stem mapping."""
    SEPARATOR_BACKENDS[name] = adapter


def _encode_stem_mp3(stem_wav: Path, out_mp3: Path) -> None:
    if not stem_wav.exists():
        raise RuntimeError(f"Missing separated stem: {stem_wav}")
    temporary = out_mp3.with_suffix(".tmp.mp3")
    encode_cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(stem_wav),
        "-codec:a",
        "libmp3lame",
        "-b:a",
        "192k",
        str(temporary),
    ]
    enc_res = subprocess.run(encode_cmd, capture_output=True, text=True)
    if enc_res.returncode != 0:
        raise RuntimeError(f"MP3 encode failed for {stem_wav.name}: {enc_res.stderr.strip()}")
    temporary.replace(out_mp3)


def _run_demucs(wav_path: Path, track_dir: Path, model: str) -> Dict[str, Path]:
    names = SIX_STEM_NAMES if model == "htdemucs_6s" else STEM_NAMES
    stems_dir = track_dir / "stems"
    stems_dir.mkdir(parents=True, exist_ok=True)
    mp3_paths = {name: stems_dir / f"{name}.mp3" for name in names}
    if all(path.exists() and path.stat().st_size > 0 for path in mp3_paths.values()):
        return mp3_paths

    demucs_out = track_dir / "_demucs"
    runner = Path(__file__).resolve().parent / "demucs_runner.py"
    jobs = str(min(8, max(2, os.cpu_count() or 4)))
    cmd = [sys.executable, str(runner), "-n", model, "-d", settings.device,
           "-j", jobs, "-o", str(demucs_out), str(wav_path)]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"Demucs separation failed: {res.stderr.strip()}")

    model_dir = demucs_out / model / wav_path.stem
    if not model_dir.exists():
        raise RuntimeError(f"Expected Demucs output directory not found: {model_dir}")

    with ThreadPoolExecutor(max_workers=len(names)) as pool:
        futures = [pool.submit(_encode_stem_mp3, model_dir / f"{name}.wav", mp3_paths[name])
                   for name in names]
        for future in futures:
            future.result()
    return mp3_paths


def _demucs_adapter(wav_path: Path, track_dir: Path) -> Dict[str, Path]:
    model = settings.demucs_model
    if model not in SUPPORTED_MODELS:
        logger.warning("separator_model_unavailable requested=%s fallback=htdemucs", model)
        model = "htdemucs"
    try:
        return _run_demucs(wav_path, track_dir, model)
    except (RuntimeError, OSError) as exc:
        if model == "htdemucs":
            raise
        logger.warning("separator_model_failed requested=%s fallback=htdemucs reason=%s", model, exc)
        return _run_demucs(wav_path, track_dir, "htdemucs")


register_separator("demucs", _demucs_adapter)


def separate_stems(wav_path: Path, track_dir: Path) -> Dict[str, Path]:
    """
    Separate source WAV into 4 stems (vocals, other/guitar, bass, drums) using Demucs (htdemucs)
    and encode each stem to 192kbps MP3 in parallel for fast browser streaming.
    """
    backend = SEPARATOR_BACKENDS.get(settings.separator_backend)
    if not backend:
        logger.warning("separator_backend_unavailable requested=%s fallback=demucs", settings.separator_backend)
        backend = SEPARATOR_BACKENDS["demucs"]
    try:
        result = backend(wav_path, track_dir)
        if not isinstance(result, dict) or not {"vocals", "other", "bass", "drums"} <= set(result):
            raise RuntimeError("Separator backend did not return the required four stems")
        return result
    except Exception:
        if backend is SEPARATOR_BACKENDS["demucs"]:
            raise
        logger.exception("separator_backend_failed requested=%s fallback=demucs", settings.separator_backend)
        return SEPARATOR_BACKENDS["demucs"](wav_path, track_dir)
