import hashlib
import json
import logging
import os
import re
import sys
import shutil
import subprocess
import time
from tempfile import TemporaryDirectory
from urllib.parse import urlparse

import certifi
from starlette.concurrency import run_in_threadpool
from pathlib import Path
from typing import Tuple

from fastapi import UploadFile

from app.config import settings

logger = logging.getLogger(__name__)


def _yt_dlp_cmd_prefix() -> list[str]:
    """
    Build a Python command prefix for yt-dlp that honors both certifi CAs and
    any proxy/system SSL_CERT_FILE without disabling TLS verification.
    """
    extra_ca = os.environ.get("SSL_CERT_FILE") or os.environ.get("REQUESTS_CA_BUNDLE")
    if extra_ca and Path(extra_ca).is_file():
        bundle = settings.cache_dir / "_combined_ca.pem"
        combined = Path(certifi.where()).read_text(encoding="utf-8", errors="ignore")
        combined += "\n" + Path(extra_ca).read_text(encoding="utf-8", errors="ignore")
        bundle.write_text(combined, encoding="utf-8")
        bootstrap = (
            "import certifi, os, runpy, sys; "
            f"p = {str(bundle)!r}; "
            "os.environ['SSL_CERT_FILE'] = p; "
            "os.environ['REQUESTS_CA_BUNDLE'] = p; "
            "certifi.where = lambda: p; "
            "sys.argv = ['yt_dlp'] + sys.argv[1:]; "
            "runpy.run_module('yt_dlp', run_name='__main__')"
        )
        return [sys.executable, "-c", bootstrap]
    return [sys.executable, "-m", "yt_dlp"]


def compute_sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def compute_sha256_file(path: Path, chunk_size: int = 1024 * 1024) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(chunk_size):
            h.update(chunk)
    return h.hexdigest()


def normalize_to_wav(input_path: Path, output_wav: Path, sample_rate: int = 44100) -> Path:
    """Convert any audio file to 44.1kHz stereo WAV via ffmpeg."""
    output_wav.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(input_path),
        "-ar",
        str(sample_rate),
        "-ac",
        "2",
        "-f",
        "wav",
        str(output_wav),
    ]
    started = time.perf_counter()
    result = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
    logger.info("analysis_stage_complete stage=normalize duration_seconds=%.3f",
                time.perf_counter() - started)
    if result.returncode != 0:
        raise RuntimeError(f"ffmpeg conversion failed: {result.stderr.strip()}")
    return output_wav


async def ingest_upload(file: UploadFile) -> Tuple[str, Path, str]:
    """Save uploaded audio, compute SHA-256 track_id, and normalize to WAV."""
    max_bytes = settings.max_upload_mb * 1024 * 1024
    digest = hashlib.sha256()
    size = 0
    with TemporaryDirectory(dir=settings.cache_dir, prefix="_upload_") as directory:
        raw_path = Path(directory) / "upload"
        with raw_path.open("wb") as output:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > max_bytes:
                    raise ValueError(f"File exceeds {settings.max_upload_mb} MB limit")
                digest.update(chunk)
                output.write(chunk)
        if size == 0:
            raise ValueError("Uploaded file is empty")
        track_id = digest.hexdigest()
        wav_path = await run_in_threadpool(_store_wav, raw_path, track_id)

    title = Path(file.filename or "Untitled Track").stem.replace("_", " ").replace("-", " ").strip()
    return track_id, wav_path, title or "Untitled Track"


def search_youtube(query: str) -> list[dict]:
    """List candidate videos without downloading their audio."""
    result = subprocess.run(
        [*_yt_dlp_cmd_prefix(), "--ignore-config", "--flat-playlist",
         "--dump-single-json", "--no-warnings", "--socket-timeout", "8",
         "--retries", "0", "--", f"ytsearch8:{query}"],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=20,
    )
    if result.returncode != 0:
        raise RuntimeError("Could not reach YouTube search")
    videos = []
    seen = set()
    for entry in json.loads(result.stdout).get("entries", []):
        if not entry:
            continue
        video_id = entry.get("id") or ""
        if not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id) or video_id in seen:
            continue
        if entry.get("live_status") in {"is_live", "is_upcoming"}:
            continue
        seen.add(video_id)
        videos.append({
            "id": video_id,
            "title": entry.get("title") or "Untitled video",
            "channel": entry.get("channel") or entry.get("uploader") or "",
            "duration": entry.get("duration"),
        })
    return videos


def ingest_youtube(url: str) -> Tuple[str, Path, str]:
    """Download audio from a YouTube URL via yt-dlp, hash it, and normalize to WAV."""
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or parsed.hostname not in {
        "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be",
    }:
        raise ValueError("Enter a YouTube video URL")
    with TemporaryDirectory(dir=settings.cache_dir, prefix="_youtube_") as directory:
        return _download_youtube(url, Path(directory))


def _download_youtube(url: str, tmp_dir: Path) -> Tuple[str, Path, str]:
    download_started = time.perf_counter()
    js_args = ["--js-runtimes", "node"] if shutil.which("node") else []

    # Fetch title first
    title_cmd = [*_yt_dlp_cmd_prefix(), "--ignore-config", *js_args, "--get-title", "--no-playlist", "--", url]
    title_res = subprocess.run(title_cmd, capture_output=True, text=True, timeout=300)
    title = title_res.stdout.strip().splitlines()[0] if title_res.returncode == 0 and title_res.stdout.strip() else "YouTube Track"

    out_template = str(tmp_dir / "%(id)s.%(ext)s")
    dl_cmd = [
        *_yt_dlp_cmd_prefix(), "--ignore-config",
        *js_args,
        "--no-playlist",
        "-f",
        "bestaudio/best",
        "-x",
        "--audio-format",
        "wav",
        "-o",
        out_template,
        "--", url,
    ]
    dl_res = subprocess.run(dl_cmd, capture_output=True, text=True, timeout=300)
    if dl_res.returncode != 0:
        raise RuntimeError(f"yt-dlp failed: {dl_res.stderr.strip()}")

    downloaded_files = sorted(tmp_dir.glob("*"), key=lambda p: p.stat().st_mtime, reverse=True)
    if not downloaded_files:
        raise RuntimeError("yt-dlp produced no output file")
    logger.info("analysis_stage_complete stage=download duration_seconds=%.3f",
                time.perf_counter() - download_started)

    downloaded = downloaded_files[0]
    track_id = compute_sha256_file(downloaded)
    return track_id, _store_wav(downloaded, track_id), title


def _store_wav(input_path: Path, track_id: str) -> Path:
    wav_path = settings.cache_dir / track_id / "source.wav"
    if not wav_path.is_file():
        normalized = input_path.parent / "normalized.wav"
        normalize_to_wav(input_path, normalized, settings.sample_rate)
        wav_path.parent.mkdir(parents=True, exist_ok=True)
        try:
            normalized.replace(wav_path)
        except PermissionError:
            if not wav_path.is_file():
                raise
    return wav_path
