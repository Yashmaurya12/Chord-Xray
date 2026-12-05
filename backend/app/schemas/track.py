from enum import Enum
from typing import Dict, List, Optional, Literal
from pydantic import BaseModel, Field


Vocabulary = Literal["basic", "standard", "full"]


class JobStatus(str, Enum):
    QUEUED = "queued"
    PROCESSING = "processing"
    COMPLETED = "completed"
    FAILED = "failed"
    CANCELLED = "cancelled"


class TrackMeta(BaseModel):
    title: str
    duration_sec: float
    sample_rate: int = 44100
    bpm: float
    time_signature: str = "4/4"
    suggested_capo: int = 0
    isolated_guitar: bool = False
    key: Optional[str] = None
    chroma_key: Optional[str] = None
    chord_key: Optional[str] = None
    key_source: Optional[Literal["chroma", "chords", "chroma+chords"]] = None
    chord_key_fit: Optional[float] = Field(None, ge=0, le=1)
    reference_cents: Optional[float] = None
    tuning: str = "standard"
    tuning_hint: Optional[str] = None
    bass_strings: int = Field(4, ge=4, le=5)
    vocabulary: Optional[Vocabulary] = None


class StemUrls(BaseModel):
    vocals: str
    guitar: str
    bass: str
    drums: str
    other: Optional[str] = None
    piano: Optional[str] = None


class ChordEvent(BaseModel):
    start_sec: float
    end_sec: float
    symbol: str
    fingering_frets: List[int] = Field(
        ...,
        description="6-element list [low_E, A, D, G, B, high_e], -1 for muted",
    )
    confidence: float
    raw_confidence: Optional[float] = Field(None, ge=0, le=1)
    calibrated_confidence: Optional[float] = Field(None, ge=0, le=1)
    verification_residual: Optional[float] = Field(None, ge=0, le=1)
    low_confidence: Optional[bool] = None
    alternatives: List[str] = Field(default_factory=list)
    bass_note: Optional[str] = None


class NoteEvent(BaseModel):
    id: str
    start_sec: float
    end_sec: float
    midi: int
    pitch_name: str
    string: int = Field(..., ge=1, le=6)
    fret: int = Field(..., ge=0, le=24)
    velocity: float = Field(..., ge=0.0, le=1.0)
    confidence: Optional[float] = Field(None, ge=0, le=1)
    technique: Optional[str] = None


class NotesByInstrument(BaseModel):
    guitar: List[NoteEvent] = Field(default_factory=list)
    guitar_rhythm: Optional[List[NoteEvent]] = None
    bass: List[NoteEvent] = Field(default_factory=list)


class TrackAnalysis(BaseModel):
    track_id: str
    meta: TrackMeta
    stems: StemUrls
    beats: List[float]
    chords: List[ChordEvent]
    notes: NotesByInstrument
    bar_boundaries: List[float] = Field(default_factory=list)
    arrangement: Optional[dict] = None


class BeatGridCorrection(BaseModel):
    beats: List[float] = Field(..., min_length=4, max_length=40000)
    meter: Literal[3, 4]
    beat_one_index: int = Field(..., ge=0)


class IngestResponse(BaseModel):
    track_id: str
    job_id: str
    status: JobStatus
    cached: bool = False


class JobStatusResponse(BaseModel):
    job_id: str
    track_id: str
    status: JobStatus
    progress: float = Field(0.0, ge=0.0, le=100.0)
    stage: str = "queued"
    error: Optional[str] = None
    analysis_url: Optional[str] = None
    eta_seconds: Optional[int] = None
    preview_url: Optional[str] = None
