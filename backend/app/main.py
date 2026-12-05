import json
import logging
import re
import subprocess
import time
from contextlib import asynccontextmanager
from typing import List

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel

from app.config import configure_device, dependency_status, settings
from app.schemas.track import (BeatGridCorrection, IngestResponse, JobStatus,
                               JobStatusResponse, TrackAnalysis, Vocabulary)
from app.services.music_analysis import analyze_stems
from app.services.guitar_tabs import GUITAR_TUNING, playable_voicing
from app.services.arrangement import refresh_cached_arrangement
from app.services.ingest import ingest_upload, ingest_youtube, search_youtube
from app.services.model_setup import get_prefetch_status, start_prefetch
from app.storage_manager import delete_track, evict_cache, list_storage
from app.worker import AnalysisQueueFull, active_track_ids, analysis_path_for, cancel_job, enqueue_track_job, get_job, recover_jobs

logger = logging.getLogger(__name__)

@asynccontextmanager
async def lifespan(app: FastAPI):
    configure_device()
    recover_jobs()
    if settings.prefetch_model_on_start and not dependency_status()["demucs_weights"]["available"]:
        start_prefetch()
    yield

app = FastAPI(title=settings.app_name, version="1.0.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class YouTubeIngestRequest(BaseModel):
    url: str


@app.get("/api/search/youtube")
def youtube_search(q: str = Query(min_length=2, max_length=120)):
    query = q.strip()
    if len(query) < 2:
        raise HTTPException(status_code=400, detail="Enter at least two characters")
    try:
        return {"videos": search_youtube(query)}
    except subprocess.TimeoutExpired as exc:
        raise HTTPException(status_code=504, detail="YouTube search timed out. Try again.") from exc
    except (RuntimeError, OSError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="YouTube search is unavailable. Try again or import audio.") from exc


@app.get("/health")
def health_check():
    return {"status": "ok", "service": settings.app_name}


@app.get("/health/details")
def health_details():
    return {"status": "ok", "service": settings.app_name, **dependency_status()}


@app.get("/api/setup/prefetch")
def prefetch_status():
    return get_prefetch_status()


@app.post("/api/setup/prefetch")
def prefetch_model():
    return start_prefetch()


@app.post("/api/ingest/upload", response_model=IngestResponse)
async def upload_audio(file: UploadFile = File(...)):
    try:
        track_id, wav_path, title = await ingest_upload(file)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Ingest failed: {exc}") from exc

    return schedule_analysis(track_id, wav_path, title)


@app.post("/api/ingest/youtube", response_model=IngestResponse)
def youtube_audio(payload: YouTubeIngestRequest):
    if not payload.url.strip():
        raise HTTPException(status_code=400, detail="YouTube URL is required")
    try:
        track_id, wav_path, title = ingest_youtube(payload.url.strip())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"YouTube ingest failed: {exc}") from exc

    return schedule_analysis(track_id, wav_path, title)


def schedule_analysis(track_id, wav_path, title, refresh=False, vocabulary=None) -> IngestResponse:
    try:
        job = enqueue_track_job(track_id, wav_path, title, refresh=refresh, vocabulary=vocabulary)
    except AnalysisQueueFull as exc:
        raise HTTPException(status_code=429, detail=str(exc)) from exc
    return IngestResponse(
        track_id=track_id, job_id=job.job_id, status=job.status,
        cached=job.status.value == "completed",
    )


def checked_track_id(track_id: str) -> str:
    if not re.fullmatch(r"[0-9a-f]{64}", track_id):
        raise HTTPException(status_code=404, detail="Track not found")
    return track_id


@app.post("/api/tracks/{track_id}/reanalyze", response_model=IngestResponse)
def reanalyze(track_id: str, vocabulary: Vocabulary | None = None):
    track = get_analysis(track_id)
    wav_path = analysis_path_for(track_id).with_name("source.wav")
    if not wav_path.is_file():
        raise HTTPException(status_code=404, detail="Original audio is unavailable")
    return schedule_analysis(track_id, wav_path, track.meta.title, refresh=True, vocabulary=vocabulary)


@app.post("/api/tracks/{track_id}/beat-grid", response_model=TrackAnalysis)
def correct_beat_grid(track_id: str, correction: BeatGridCorrection):
    """Rebuild chords, sections, and strumming from cached stems and a corrected grid."""
    from math import isfinite

    track_id = checked_track_id(track_id)
    if track_id in active_track_ids():
        raise HTTPException(status_code=409, detail="Wait for the current analysis job to finish")
    path = analysis_path_for(track_id)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Track analysis not found")
    cache_dir = settings.cache_dir / track_id
    stem_dir = cache_dir / "stems"
    source = cache_dir / "source.wav"
    guitar_name = "guitar" if (stem_dir / "guitar.mp3").is_file() else "other"
    stems = {name: stem_dir / f"{filename}.mp3" for name, filename in (
        ("guitar", guitar_name), ("bass", "bass"), ("drums", "drums"))}
    missing = [name for name, stem in stems.items() if not stem.is_file()]
    if missing:
        raise HTTPException(status_code=404, detail=f"Cached stems unavailable: {', '.join(missing)}")

    current = TrackAnalysis.model_validate_json(path.read_text(encoding="utf-8"))
    beats = correction.beats
    duration = current.meta.duration_sec
    if (correction.beat_one_index >= len(beats)
            or any(not isfinite(beat) or beat < 0 or beat >= duration for beat in beats)
            or any(right - left < .2 for left, right in zip(beats, beats[1:]))):
        raise HTTPException(status_code=422, detail="Beat times must be ordered, in range, and at least 0.2 seconds apart")
    first_beat = correction.beat_one_index
    bars = sorted({0.0, duration, *[
        round(beat, 3) for index, beat in enumerate(beats)
        if (index - first_beat) % correction.meter == 0 and 0 < beat < duration
    ]})
    if len(bars) < 3:
        raise HTTPException(status_code=422, detail="The selected meter and beat 1 do not produce at least two bars")

    try:
        result = analyze_stems(
            stems, current.meta.vocabulary or settings.chord_vocabulary,
            source_audio_path=source if source.is_file() else None,
            grid_override={"beats": beats, "bars": bars, "meter": correction.meter},
        )
    except Exception as exc:
        logger.exception("beat_grid_correction_failed track_id=%s", track_id)
        raise HTTPException(status_code=422, detail="Could not rebuild analysis from the corrected beat grid") from exc

    duration, rhythm, cents, key, chords, arrangement, key_details = result
    tuning = tuple(GUITAR_TUNING[string] for string in range(6, 0, -1))
    chords = [chord.model_copy(update={"fingering_frets": list(playable_voicing(
        chord.symbol, tuning, tuple(chord.fingering_frets)))}) for chord in chords]
    updated = current.model_copy(update={
        "meta": current.meta.model_copy(update={
            "duration_sec": duration, "bpm": rhythm.bpm, "time_signature": f"{rhythm.meter}/4",
            "suggested_capo": arrangement["capo"], "key": key, "reference_cents": cents,
            "chroma_key": key_details["chroma_key"], "chord_key": key_details["chord_key"],
            "key_source": key_details["key_source"], "chord_key_fit": key_details["chord_key_fit"],
        }),
        "beats": rhythm.beats,
        "bar_boundaries": rhythm.bars,
        "chords": chords,
        "arrangement": arrangement,
    })
    temporary = path.with_suffix(".grid.tmp")
    try:
        temporary.write_text(updated.model_dump_json(indent=2), encoding="utf-8")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    return updated


@app.get("/api/jobs/{job_id}", response_model=JobStatusResponse)
def job_status(job_id: str):
    job = get_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@app.get("/api/jobs/{job_id}/preview", response_model=TrackAnalysis)
def job_preview(job_id: str):
    from app.worker import _preview_path
    if not get_job(job_id):
        raise HTTPException(status_code=404, detail="Job not found")
    path = _preview_path(job_id)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Chord preview is not ready")
    return TrackAnalysis.model_validate_json(path.read_text(encoding="utf-8"))


@app.get("/api/jobs/{job_id}/events")
def job_events(job_id: str):
    if not get_job(job_id):
        raise HTTPException(status_code=404, detail="Job not found")

    def stream():
        while True:
            job = get_job(job_id)
            if not job:
                return
            yield "data: " + job.model_dump_json() + "\n\n"
            if job.status in (JobStatus.COMPLETED, JobStatus.FAILED, JobStatus.CANCELLED):
                return
            time.sleep(1)

    return StreamingResponse(stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.post("/api/jobs/{job_id}/cancel", response_model=JobStatusResponse)
def cancel_analysis_job(job_id: str):
    job = cancel_job(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@app.get("/api/storage")
def storage_status():
    return list_storage(active_track_ids())


@app.post("/api/storage/cleanup")
def cleanup_storage():
    result = evict_cache(active_track_ids())
    return {**result, **list_storage(active_track_ids())}


@app.delete("/api/storage/tracks/{track_id}")
def remove_cached_track(track_id: str):
    track_id = checked_track_id(track_id)
    try:
        removed = delete_track(track_id, active_track_ids())
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if not removed:
        raise HTTPException(status_code=404, detail="Cached track not found")
    return {"deleted": True, "track_id": track_id}


@app.get("/api/tracks/{track_id}/analysis", response_model=TrackAnalysis)
def get_analysis(track_id: str):
    path = analysis_path_for(checked_track_id(track_id))
    if not path.exists():
        raise HTTPException(status_code=404, detail="Track analysis not found")
    data = json.loads(path.read_text(encoding="utf-8"))
    return refresh_cached_arrangement(TrackAnalysis(**data))


@app.get("/api/tracks/{track_id}/stems/{stem_filename}")
def get_stem(track_id: str, stem_filename: str):
    allowed = {"vocals.mp3", "other.mp3", "bass.mp3", "drums.mp3", "guitar.mp3", "piano.mp3"}
    if stem_filename not in allowed:
        raise HTTPException(status_code=400, detail="Invalid stem filename")

    stem_path = settings.cache_dir / checked_track_id(track_id) / "stems" / stem_filename
    if not stem_path.exists():
        raise HTTPException(status_code=404, detail="Stem file not found")

    return FileResponse(
        path=stem_path,
        media_type="audio/mpeg",
        filename=stem_filename,
        headers={"Accept-Ranges": "bytes"},
    )


@app.get("/api/tracks")
def list_cached_tracks() -> List[dict]:
    items: List[dict] = []
    if not settings.cache_dir.exists():
        return items
    for track_dir in settings.cache_dir.iterdir():
        if not track_dir.is_dir() or track_dir.name.startswith("_"):
            continue
        a_path = track_dir / "analysis.json"
        if a_path.exists():
            try:
                data = json.loads(a_path.read_text(encoding="utf-8"))
                items.append({"track_id": data["track_id"], "meta": data["meta"]})
            except Exception:
                continue
    return items
