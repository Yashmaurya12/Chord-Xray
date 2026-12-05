import json
import logging
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Dict, Optional

from app.config import settings
from app import queue_store
from app.schemas.track import (
    JobStatus,
    JobStatusResponse,
    NotesByInstrument,
    StemUrls,
    TrackAnalysis,
    TrackMeta,
    Vocabulary,
)
from app.storage_manager import evict_cache, write_base_provenance
from app.services.feature_bundle import write_feature_bundle
from app.services.edit_overlay import invalidate_derived_cache
from app.services.music_analysis import analyze_stems
from app.services.guitar_tabs import (assign_guitar_tab, detect_bass_strings, detect_guitar_tuning,
                                     infer_tuning, playable_voicing, verify_onsets)
from app.services.fretboard import BASS_TUNING, GUITAR_TUNING, GUITAR_TUNINGS, solve_fretboard_viterbi, solve_rhythm_fretboard
from app.services.transcriber import _filter_lead_line
from app.services.separator import separate_stems
from app.services.transcriber import transcribe_guitar_and_bass

logger = logging.getLogger(__name__)


def _log_stage(stage: str, started: float, track_id: str) -> None:
    logger.info("analysis_stage_complete stage=%s duration_seconds=%.3f track_id=%s",
                stage, time.perf_counter() - started, track_id)


@dataclass
class JobRecord:
    job_id: str
    track_id: str
    title: str
    wav_path: Path
    vocabulary: Optional[Vocabulary] = None
    status: JobStatus = JobStatus.QUEUED
    progress: float = 0.0
    stage: str = "queued"
    error: Optional[str] = None
    queued_at: float = field(default_factory=time.time)
    started_at: Optional[float] = None
    cancel_requested: bool = False


_JOBS: Dict[str, JobRecord] = {}
_JOBS_LOCK = threading.RLock()
_WORKERS_STARTED = False
_WORKER_START_LOCK = threading.Lock()
_MAX_PENDING = 8


def _queue_path() -> Path:
    return settings.storage_dir / "analysis_queue.sqlite3"


def _start_queue_workers() -> None:
    global _WORKERS_STARTED
    with _WORKER_START_LOCK:
        if _WORKERS_STARTED:
            return
        for index in range(max(1, min(4, settings.queue_concurrency))):
            threading.Thread(target=_queue_worker, name=f"analysis-worker-{index + 1}", daemon=True).start()
        _WORKERS_STARTED = True


def _queue_worker() -> None:
    while True:
        job_id = queue_store.claim(_queue_path())
        if not job_id:
            time.sleep(.5)
            continue
        with _JOBS_LOCK:
            record = _JOBS.get(job_id)
        if not record or record.status == JobStatus.CANCELLED:
            queue_store.set_status(_queue_path(), job_id, "cancelled")
            continue
        _run_pipeline(job_id)


def cancel_job(job_id: str) -> Optional[JobStatusResponse]:
    with _JOBS_LOCK:
        record = _JOBS.get(job_id)
        if not record:
            return None
        if record.status in (JobStatus.COMPLETED, JobStatus.FAILED, JobStatus.CANCELLED):
            return get_job(job_id)
        record.cancel_requested = True
        if record.status == JobStatus.QUEUED:
            record.status = JobStatus.CANCELLED
            record.stage = "cancelled"
            _save_job(record)
            queue_store.set_status(_queue_path(), job_id, "cancelled")
        return get_job(job_id)


def active_track_ids():
    with _JOBS_LOCK:
        return [item.track_id for item in _JOBS.values()
                if item.status in (JobStatus.QUEUED, JobStatus.PROCESSING)]


class AnalysisQueueFull(Exception):
    pass


def _save_job(rec: JobRecord) -> None:
    folder = settings.cache_dir / "_jobs"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{rec.job_id}.json"
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps({**asdict(rec), "wav_path": str(rec.wav_path)}), encoding="utf-8")
    temporary.replace(path)


def recover_jobs() -> None:
    with _JOBS_LOCK:
        for path in sorted((settings.cache_dir / "_jobs").glob("*.json"), key=lambda item: item.stat().st_mtime):
            if path.stem in _JOBS:
                continue
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                data["status"] = JobStatus(data["status"])
                data["wav_path"] = Path(data["wav_path"])
                rec = JobRecord(**data)
            except (OSError, ValueError, TypeError, KeyError):
                continue
            _JOBS[rec.job_id] = rec
            if rec.cancel_requested and rec.status in (JobStatus.QUEUED, JobStatus.PROCESSING):
                _update_job(rec.job_id, status=JobStatus.CANCELLED, stage="cancelled")
            elif rec.status in (JobStatus.QUEUED, JobStatus.PROCESSING):
                _update_job(rec.job_id, status=JobStatus.QUEUED, stage="queued", progress=0)
                queue_store.enqueue(_queue_path(), rec.job_id, reset=True)
    _start_queue_workers()


def analysis_path_for(track_id: str) -> Path:
    return settings.cache_dir / track_id / "analysis.json"


def is_track_cached(track_id: str) -> bool:
    p = analysis_path_for(track_id)
    return p.exists() and p.stat().st_size > 0


def get_job(job_id: str) -> Optional[JobStatusResponse]:
    with _JOBS_LOCK:
        rec = _JOBS.get(job_id)
        if not rec:
            return None
        eta = None
        if rec.status == JobStatus.PROCESSING and rec.started_at and rec.progress > 0:
            elapsed = time.time() - rec.started_at
            eta = max(0, int(elapsed * (100 - rec.progress) / rec.progress))
        elif rec.status == JobStatus.QUEUED:
            ahead = sum(1 for item in _JOBS.values() if item.status == JobStatus.QUEUED and item.queued_at < rec.queued_at)
            eta = int((ahead + 1) * 300 / max(1, settings.queue_concurrency))
        return JobStatusResponse(
            job_id=rec.job_id,
            track_id=rec.track_id,
            status=rec.status,
            progress=rec.progress,
            stage=rec.stage,
            error=rec.error,
            analysis_url=f"/api/tracks/{rec.track_id}/analysis"
            if rec.status == JobStatus.COMPLETED
            else None,
            eta_seconds=eta,
            preview_url=f"/api/jobs/{rec.job_id}/preview"
            if rec.stage in ("transcribing_notes", "solving_fretboard", "completed")
            and (_preview_path(rec.job_id)).is_file() else None,
        )


def _update_job(job_id: str, **kwargs) -> None:
    with _JOBS_LOCK:
        rec = _JOBS.get(job_id)
        if rec:
            for k, v in kwargs.items():
                setattr(rec, k, v)
            if "status" in kwargs:
                queue_store.set_status(_queue_path(), job_id, rec.status.value)
            _save_job(rec)


def _cancel_if_requested(job_id: str) -> bool:
    with _JOBS_LOCK:
        rec = _JOBS.get(job_id)
        cancelled = bool(rec and rec.cancel_requested)
    if cancelled:
        _update_job(job_id, status=JobStatus.CANCELLED, stage="cancelled")
        _preview_path(job_id).unlink(missing_ok=True)
    return cancelled


def _preview_path(job_id: str) -> Path:
    return settings.cache_dir / "_jobs" / f"{job_id}.preview.json"


def _run_pipeline(job_id: str) -> None:
    with _JOBS_LOCK:
        rec = _JOBS[job_id]
        if rec.cancel_requested:
            rec.status = JobStatus.CANCELLED
            rec.stage = "cancelled"
            _save_job(rec)
            queue_store.set_status(_queue_path(), job_id, JobStatus.CANCELLED.value)
            return
        track_id = rec.track_id
        wav_path = rec.wav_path
        title = rec.title
        vocabulary = rec.vocabulary or settings.chord_vocabulary
        rec.started_at = time.time()
        _save_job(rec)

    track_dir = settings.cache_dir / track_id

    try:
        stage_started = time.perf_counter()
        _update_job(job_id, status=JobStatus.PROCESSING, progress=10.0, stage="separating_stems")
        stems = separate_stems(wav_path, track_dir)
        guitar_path = stems.get("guitar", stems["other"])
        _log_stage("separate", stage_started, track_id)
        if _cancel_if_requested(job_id):
            return

        stage_started = time.perf_counter()
        _update_job(job_id, progress=45.0, stage="analyzing_beats_and_chords")
        feature_bundle = {}
        duration_sec, rhythm, cents, key, chords, arrangement, key_details = analyze_stems(
            stems, vocabulary, settings.arrangement_review_url, settings.arrangement_review_token,
            source_audio_path=wav_path, audio_hash=track_id, feature_bundle_out=feature_bundle)
        tuning = tuple(GUITAR_TUNING[string] for string in range(6, 0, -1))
        chords = [chord.model_copy(update={"fingering_frets": list(playable_voicing(
            chord.symbol, tuning, tuple(chord.fingering_frets)))}) for chord in chords]
        _log_stage("beats_chords_arrangement", stage_started, track_id)
        if _cancel_if_requested(job_id):
            return

        preview = TrackAnalysis(
            track_id=track_id,
            meta=TrackMeta(title=title, duration_sec=duration_sec, sample_rate=settings.sample_rate,
                           bpm=rhythm.bpm, time_signature=f"{rhythm.meter}/4",
                           suggested_capo=arrangement["capo"], key=key,
                           chroma_key=key_details["chroma_key"], chord_key=key_details["chord_key"],
                           key_source=key_details["key_source"], chord_key_fit=key_details["chord_key_fit"],
                           reference_cents=cents,
                           vocabulary=vocabulary, isolated_guitar="guitar" in stems),
            stems=StemUrls(vocals=f"/api/tracks/{track_id}/stems/vocals.mp3",
                           guitar=f"/api/tracks/{track_id}/stems/{guitar_path.name}",
                           bass=f"/api/tracks/{track_id}/stems/bass.mp3",
                           drums=f"/api/tracks/{track_id}/stems/drums.mp3",
                           other=f"/api/tracks/{track_id}/stems/other.mp3" if "guitar" in stems else None,
                           piano=f"/api/tracks/{track_id}/stems/piano.mp3" if "piano" in stems else None),
            beats=rhythm.beats, bar_boundaries=rhythm.bars, arrangement=arrangement,
            chords=chords, notes=NotesByInstrument())
        preview_path = _preview_path(job_id)
        preview_path.parent.mkdir(parents=True, exist_ok=True)
        preview_temp = preview_path.with_suffix(".tmp")
        preview_temp.write_text(preview.model_dump_json(indent=2), encoding="utf-8")
        preview_temp.replace(preview_path)

        stage_started = time.perf_counter()
        _update_job(job_id, progress=70.0, stage="transcribing_notes")
        raw_notes = transcribe_guitar_and_bass(guitar_path, stems["bass"])
        _log_stage("transcribe", stage_started, track_id)
        if _cancel_if_requested(job_id):
            return

        stage_started = time.perf_counter()
        _update_job(job_id, progress=90.0, stage="solving_fretboard")
        guitar_verified = verify_onsets(raw_notes["guitar_rhythm"], rhythm.onsets)
        tuning_name = detect_guitar_tuning(guitar_verified, settings.guitar_tuning)
        guitar_tuning = GUITAR_TUNINGS.get(tuning_name, GUITAR_TUNING)
        bass_string_count = detect_bass_strings(raw_notes["bass"], settings.bass_strings)
        bass_tuning = BASS_TUNING if bass_string_count == 4 else {1: 43, 2: 38, 3: 33, 4: 28, 5: 23}
        chords = [chord.model_copy(update={"fingering_frets": list(playable_voicing(
            chord.symbol, tuple(guitar_tuning[string] for string in range(6, 0, -1)),
            tuple(chord.fingering_frets)))}) for chord in chords]
        guitar_notes = assign_guitar_tab(_filter_lead_line(guitar_verified), chords,
                                         tuning=guitar_tuning, position=settings.fretboard_position)
        bass_notes = solve_fretboard_viterbi(raw_notes["bass"], instrument="bass",
                                             tuning=bass_tuning, position=settings.fretboard_position)
        _log_stage("fretboard", stage_started, track_id)

        analysis = TrackAnalysis(
            track_id=track_id,
            meta=TrackMeta(
                title=title,
                duration_sec=duration_sec,
                sample_rate=settings.sample_rate,
                bpm=rhythm.bpm,
                time_signature=f"{rhythm.meter}/4",
                suggested_capo=arrangement["capo"],
                key=key,
                chroma_key=key_details["chroma_key"],
                chord_key=key_details["chord_key"],
                key_source=key_details["key_source"],
                chord_key_fit=key_details["chord_key_fit"],
                reference_cents=cents,
                tuning_hint=infer_tuning(guitar_verified),
                tuning=tuning_name,
                bass_strings=bass_string_count,
                vocabulary=vocabulary,
                isolated_guitar="guitar" in stems,
            ),
            stems=StemUrls(
                vocals=f"/api/tracks/{track_id}/stems/vocals.mp3",
                guitar=f"/api/tracks/{track_id}/stems/{guitar_path.name}",
                bass=f"/api/tracks/{track_id}/stems/bass.mp3",
                drums=f"/api/tracks/{track_id}/stems/drums.mp3",
                other=f"/api/tracks/{track_id}/stems/other.mp3" if "guitar" in stems else None,
                piano=f"/api/tracks/{track_id}/stems/piano.mp3" if "piano" in stems else None,
            ),
            beats=rhythm.beats,
            bar_boundaries=rhythm.bars,
            arrangement=arrangement,
            chords=chords,
            notes=NotesByInstrument(
                guitar=guitar_notes,
                guitar_rhythm=assign_guitar_tab(guitar_verified, chords, prefix="r"),
                bass=bass_notes,
            ),
        )

        out_path = analysis_path_for(track_id)
        temporary = out_path.with_suffix(".tmp")
        temporary.write_text(analysis.model_dump_json(indent=2), encoding="utf-8")
        temporary.replace(out_path)
        if feature_bundle:
            try:
                write_feature_bundle(track_dir, feature_bundle)
            except (OSError, ValueError) as exc:
                logger.warning("feature_bundle_write_failed track_id=%s reason=%s", track_id, exc)
        write_base_provenance(out_path.parent)
        invalidate_derived_cache(track_id)

        _update_job(job_id, status=JobStatus.COMPLETED, progress=100.0, stage="completed")
        _preview_path(job_id).unlink(missing_ok=True)
        evict_cache(active_track_ids())
    except Exception as exc:
        logger.exception("analysis_job_failed track_id=%s", track_id)
        _update_job(job_id, status=JobStatus.FAILED, stage="failed", error=str(exc))
        _preview_path(job_id).unlink(missing_ok=True)


def enqueue_track_job(track_id: str, wav_path: Path, title: str, refresh: bool = False, vocabulary: Optional[Vocabulary] = None) -> JobStatusResponse:
    with _JOBS_LOCK:
        pending = [rec for rec in _JOBS.values() if rec.status in (JobStatus.QUEUED, JobStatus.PROCESSING)]
        for rec in pending:
            if rec.track_id == track_id:
                return get_job(rec.job_id)

        cached = not refresh and is_track_cached(track_id)
        if not cached and len(pending) >= _MAX_PENDING:
            raise AnalysisQueueFull("Analysis queue is full. Try again after a track finishes.")
        job_id = uuid.uuid4().hex[:12]
        rec = JobRecord(job_id=job_id, track_id=track_id, title=title, wav_path=wav_path, vocabulary=vocabulary)
        if cached:
            rec.status = JobStatus.COMPLETED
            rec.progress = 100
            rec.stage = "completed"
        _save_job(rec)
        _JOBS[job_id] = rec
        queue_store.enqueue(_queue_path(), job_id)
        if cached:
            queue_store.set_status(_queue_path(), job_id, JobStatus.COMPLETED.value)
        else:
            _start_queue_workers()
        return get_job(job_id)
