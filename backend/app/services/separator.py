import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict

from app.config import settings

STEM_NAMES = ("vocals", "other", "bass", "drums")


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


def separate_stems(wav_path: Path, track_dir: Path) -> Dict[str, Path]:
    """
    Separate source WAV into 4 stems (vocals, other/guitar, bass, drums) using Demucs (htdemucs)
    and encode each stem to 192kbps MP3 in parallel for fast browser streaming.
    """
    stems_dir = track_dir / "stems"
    stems_dir.mkdir(parents=True, exist_ok=True)

    guitar_source = "guitar" if settings.demucs_model == "htdemucs_6s" else "other"
    source_names = {name: guitar_source if name == "other" else name for name in STEM_NAMES}
    mp3_paths = {name: stems_dir / f"{source}.mp3" for name, source in source_names.items()}
    if all(p.exists() and p.stat().st_size > 0 for p in mp3_paths.values()):
        return mp3_paths

    demucs_out = track_dir / "_demucs"
    runner = Path(__file__).resolve().parent / "demucs_runner.py"
    jobs = str(min(8, max(2, os.cpu_count() or 4)))
    cmd = [
        sys.executable,
        str(runner),
        "-n",
        settings.demucs_model,
        "-d",
        settings.device,
        "-j",
        jobs,
        "-o",
        str(demucs_out),
        str(wav_path),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        raise RuntimeError(f"Demucs separation failed: {res.stderr.strip()}")

    model_dir = demucs_out / settings.demucs_model / wav_path.stem
    if not model_dir.exists():
        raise RuntimeError(f"Expected Demucs output directory not found: {model_dir}")

    with ThreadPoolExecutor(max_workers=4) as pool:
        futures = [
            pool.submit(_encode_stem_mp3, model_dir / f"{source_names[stem]}.wav", mp3_paths[stem])
            for stem in STEM_NAMES
        ]
        for f in futures:
            f.result()

    return mp3_paths
