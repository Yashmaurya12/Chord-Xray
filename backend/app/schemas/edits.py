"""Versioned request/response models for user-authored analysis overlays."""
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator


class _Payload(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class BeatAnchorDelta(_Payload):
    timeSec: float = Field(ge=0)
    deltaSec: float


class BeatGridPayload(_Payload):
    meter: Optional[Literal[3, 4]] = None
    beatOneTimeSec: Optional[float] = Field(None, ge=0)
    tempoDeltaBpm: Optional[float] = None
    anchorDeltas: List[BeatAnchorDelta] = Field(default_factory=list, max_length=2000)


class ChordPayload(_Payload):
    symbol: str = Field(min_length=1, max_length=24)
    sourceSymbol: Optional[str] = Field(None, max_length=24)
    startSec: Optional[float] = Field(None, ge=0)
    endSec: Optional[float] = Field(None, ge=0)

    @model_validator(mode="after")
    def validate_range(self):
        if self.startSec is not None and self.endSec is not None and self.endSec <= self.startSec:
            raise ValueError("Chord edit end must follow its start")
        return self


class RepeatTarget(_Payload):
    startSec: float = Field(ge=0)
    endSec: float = Field(ge=0)

    @model_validator(mode="after")
    def validate_range(self):
        if self.endSec <= self.startSec:
            raise ValueError("Repeat target end must follow its start")
        return self


class RepeatChordPayload(ChordPayload):
    targets: List[RepeatTarget] = Field(min_length=1, max_length=500)
    signature: Optional[str] = Field(None, max_length=1000)
    slot: Optional[int] = Field(None, ge=0)


class TabPayload(_Payload):
    instrument: Literal["guitar", "guitar_rhythm", "bass"] = "guitar"
    sourceId: Optional[str] = Field(None, max_length=200)
    sourceMidi: Optional[int] = Field(None, ge=0, le=127)
    rhythm: Optional[bool] = None
    vocabulary: Optional[str] = Field(None, max_length=32)
    note: Optional[Dict[str, Any]] = None
    action: Optional[Literal["add", "replace", "delete"]] = None


class LoopPayload(_Payload):
    enabled: bool
    startSec: Optional[float] = Field(None, ge=0)
    endSec: Optional[float] = Field(None, ge=0)
    saved: Optional[bool] = None
    label: Optional[str] = Field(None, max_length=120)
    clear: Optional[bool] = None

    @model_validator(mode="after")
    def validate_range(self):
        if self.clear:
            if self.enabled:
                raise ValueError("A cleared loop cannot remain enabled")
            return self
        if self.startSec is None or self.endSec is None or self.endSec <= self.startSec:
            raise ValueError("Loop end must follow its start")
        return self


class UndoPayload(_Payload):
    targetGroupId: str = Field(min_length=1, max_length=100)


class RedoPayload(_Payload):
    targetUndoOpId: str = Field(min_length=1, max_length=100)


class EditAnchor(BaseModel):
    model_config = ConfigDict(extra="forbid")

    startSec: Optional[float] = Field(None, ge=0)
    endSec: Optional[float] = Field(None, ge=0)
    beatIndexHint: Optional[int] = Field(None, ge=0)
    toleranceBeats: float = Field(0.5, ge=0, le=2)


class EditOperation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    opId: str = Field(min_length=1, max_length=100)
    groupId: str = Field(min_length=1, max_length=100)
    type: str = Field(min_length=1, max_length=64)
    createdAt: str = Field(min_length=1, max_length=64)
    anchor: Optional[EditAnchor] = None
    payload: Dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_known_payload(self):
        schemas = {
            "beatGrid.set": BeatGridPayload,
            "chord.set": ChordPayload,
            "chord.repeatSet": RepeatChordPayload,
            "tab.set": TabPayload,
            "loop.set": LoopPayload,
            "history.undo": UndoPayload,
            "history.redo": RedoPayload,
        }
        schema = schemas.get(self.type)
        if schema is not None:
            schema.model_validate(self.payload)
        return self


class EditOverlayRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    schemaVersion: Literal[1]
    audioHash: str = Field(pattern=r"^[0-9a-f]{64}$")
    revision: int = Field(ge=0)
    operations: List[EditOperation] = Field(max_length=10_000)


class EditResolution(BaseModel):
    opId: str
    groupId: str
    status: Literal["applied", "applied-shifted", "unresolved", "superseded"]
    message: Optional[str] = None


class DerivedAnalysisResponse(BaseModel):
    analysis: Dict[str, Any]
    cacheKey: str
    effectiveOperationsHash: str
    resolutions: List[EditResolution]
    warnings: List[str] = Field(default_factory=list)
