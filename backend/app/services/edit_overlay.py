"""Resolve append-only user edits without changing the cached base analysis."""
from __future__ import annotations

import hashlib
import json
import logging
import math
import os
import re
import tempfile
import copy
from pathlib import Path
from typing import Any

from app.config import settings
from app.schemas.edits import EditOperation
from app.schemas.track import NoteEvent, TrackAnalysis
from app.services.guitar_tabs import GUITAR_TUNING, playable_voicing
from app.services.music_analysis import analyze_stems
from app.services.feature_bundle import write_feature_bundle

KNOWN_TYPES = {
    "beatGrid.set", "chord.set", "chord.repeatSet", "tab.set", "loop.set",
    "history.undo", "history.redo",
}
logger = logging.getLogger(__name__)
_CHORD = re.compile(r"^(?:[A-G](?:#|b)?(?:m|maj|min|dim|aug|sus2|sus4|add\d+|\d+)*(?:/[A-G](?:#|b)?)?|N\.C\.)$")


def _stable_json(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def _safe_operation(op: EditOperation, warnings: list[str]) -> dict[str, Any] | None:
    """Keep only the version-1 data fields understood by this resolver."""
    allowed_payload = {
        "beatGrid.set": {"meter", "beatOneTimeSec", "tempoDeltaBpm", "anchorDeltas"},
        "chord.set": {"symbol", "sourceSymbol", "startSec", "endSec"},
        "chord.repeatSet": {"symbol", "sourceSymbol", "targets", "signature", "slot"},
        "tab.set": {"instrument", "sourceId", "sourceMidi", "rhythm", "vocabulary", "note", "action"},
        "loop.set": {"enabled", "startSec", "endSec", "saved", "label", "clear"},
        "history.undo": {"targetGroupId"},
        "history.redo": {"targetUndoOpId"},
    }
    if op.type not in KNOWN_TYPES:
        warnings.append(f"Ignored unknown operation type: {op.type}")
        return None
    payload = op.payload
    extra = set(payload) - allowed_payload[op.type]
    if extra:
        warnings.append(f"Ignored unsupported payload fields for {op.type}: {', '.join(sorted(extra))}")
    clean_payload = {key: payload[key] for key in allowed_payload[op.type] if key in payload}
    anchor = op.anchor.model_dump(exclude_none=True) if op.anchor else None
    return {"opId": op.opId, "groupId": op.groupId, "type": op.type,
            "createdAt": op.createdAt, "anchor": anchor, "payload": clean_payload}


def effective_operations(raw_ops: list[EditOperation]) -> tuple[list[dict[str, Any]], list[str]]:
    warnings: list[str] = []
    accepted: list[dict[str, Any]] = []
    ids: set[str] = set()
    for model in raw_ops:
        op = _safe_operation(model, warnings)
        if op is None:
            continue
        if op["opId"] in ids:
            warnings.append(f"Ignored duplicate operation id: {op['opId']}")
            continue
        ids.add(op["opId"])
        accepted.append(op)

    active: dict[str, bool] = {}
    undo_group: dict[str, str] = {}
    undo_to_group: dict[str, str] = {}
    redo_stack: list[str] = []
    for op in accepted:
        kind, group_id, payload = op["type"], op["groupId"], op["payload"]
        if kind not in ("history.undo", "history.redo"):
            active.setdefault(group_id, True)
            redo_stack.clear()
            continue
        if kind == "history.undo":
            target = payload.get("targetGroupId")
            if isinstance(target, str) and target in active and active[target]:
                active[target] = False
                undo_group[target] = op["opId"]
                undo_to_group[op["opId"]] = target
                redo_stack.append(op["opId"])
            else:
                warnings.append(f"Ignored undo with no active target: {op['opId']}")
        else:
            undo_id = payload.get("targetUndoOpId")
            target = undo_to_group.get(undo_id) if isinstance(undo_id, str) else None
            if (target is not None and redo_stack and redo_stack[-1] == undo_id
                    and undo_group.get(target) == undo_id and not active.get(target, True)):
                active[target] = True
                undo_group.pop(target, None)
                redo_stack.pop()
            else:
                warnings.append(f"Ignored redo that does not target the latest active undo: {op['opId']}")
    effective = [op for op in accepted if op["type"] not in ("history.undo", "history.redo")
                 and active.get(op["groupId"], True)]
    return effective, warnings


def _status(op: dict[str, Any], value: str, message: str | None = None) -> dict[str, Any]:
    return {"opId": op["opId"], "groupId": op["groupId"], "status": value, "message": message}


def _tolerance_sec(op: dict[str, Any], bpm: float) -> float:
    beats = (op.get("anchor") or {}).get("toleranceBeats", 0.5)
    return 60.0 / max(1.0, bpm) * float(beats)


def _make_grid(base: TrackAnalysis, grid_ops: list[dict[str, Any]]):
    beats = list(base.beats)
    duration = base.meta.duration_sec
    inferred_meter = int(base.meta.time_signature.split("/")[0]) if "/" in base.meta.time_signature else 4
    meter = inferred_meter if inferred_meter in (3, 4) else 4
    bpm = base.meta.bpm
    resolutions: dict[str, dict[str, Any]] = {}
    anchor_owner: dict[int, str] = {}
    beat_one_index = 0
    changed = False

    for op in grid_ops:
        payload = op["payload"]
        snapshot = (list(beats), meter, bpm, beat_one_index, changed, dict(anchor_owner), copy.deepcopy(resolutions))
        start_changed = False
        shifted = False
        failure = None
        if not beats:
            resolutions[op["opId"]] = _status(op, "unresolved", "Base analysis has no beat grid.")
            continue
        if "meter" in payload:
            if payload["meter"] not in (3, 4):
                failure = "Meter must be 3 or 4."
            else:
                meter = int(payload["meter"])
                start_changed = changed = True

        tempo_delta = payload.get("tempoDeltaBpm", 0)
        if tempo_delta and failure is None:
            new_bpm = bpm + float(tempo_delta)
            if not math.isfinite(new_bpm) or not 30 <= new_bpm <= 300:
                failure = "Tempo correction is outside 30–300 BPM."
            else:
                pivot = float(payload.get("beatOneTimeSec", beats[0]))
                factor = bpm / new_bpm
                beats = [pivot + (beat - pivot) * factor for beat in beats]
                bpm = new_bpm
                start_changed = changed = True

        anchor_results = []
        for correction in payload.get("anchorDeltas", []) if failure is None else []:
            if not isinstance(correction, dict):
                failure = "Beat-grid anchor delta has invalid fields."
                break
            time_sec, delta_sec = correction.get("timeSec"), correction.get("deltaSec")
            if not isinstance(time_sec, (int, float)) or not isinstance(delta_sec, (int, float)):
                failure = "Beat-grid anchor delta has invalid fields."
                break
            if not math.isfinite(time_sec) or not math.isfinite(delta_sec):
                failure = "Beat-grid anchor delta must use finite values."
                break
            index = min(range(len(beats)), key=lambda i: abs(beats[i] - time_sec))
            if abs(beats[index] - time_sec) > _tolerance_sec(op, bpm):
                anchor_results.append(False)
                failure = "A beat-grid anchor is farther than half a beat from the grid."
                break
            shifted = shifted or abs(beats[index] - time_sec) > 0.01
            previous_owner = anchor_owner.get(index)
            if previous_owner:
                previous = resolutions[previous_owner]
                previous.update(status="superseded", message="A later beat-grid edit replaced this anchor.")
            beats[index] += float(delta_sec)
            anchor_owner[index] = op["opId"]
            anchor_results.append(True)
            start_changed = changed = True

        if "beatOneTimeSec" in payload and failure is None:
            target = payload["beatOneTimeSec"]
            index = min(range(len(beats)), key=lambda i: abs(beats[i] - target))
            if abs(beats[index] - target) > _tolerance_sec(op, bpm):
                failure = "Beat-one anchor is farther than half a beat from the grid."
            else:
                shifted = shifted or abs(beats[index] - target) > 0.01
                beat_one_index = index
                start_changed = changed = True

        if failure is None and (any(right - left < 0.2 for left, right in zip(beats, beats[1:]))
                                or any(beat < 0 or beat >= duration for beat in beats)):
            failure = "Correction would make the beat grid invalid."
        if failure is None and not start_changed:
            failure = "Beat-grid operation contains no effective correction."
        if failure:
            beats, meter, bpm, beat_one_index, changed, anchor_owner, resolutions = snapshot
            resolutions[op["opId"]] = _status(op, "unresolved", failure)
            continue
        resolutions.setdefault(op["opId"], _status(op, "applied-shifted" if shifted else "applied"))

    if not changed:
        return None, resolutions
    bars = sorted({0.0, duration, *[round(beat, 3) for index, beat in enumerate(beats)
                                     if (index - beat_one_index) % meter == 0 and 0 < beat < duration]})
    if len(bars) < 3:
        for op in grid_ops:
            resolutions[op["opId"]] = _status(op, "unresolved", "Corrected grid does not make two complete bars.")
        return None, resolutions
    return {"beats": beats, "bars": bars, "meter": meter}, resolutions


def _find_chord(chords, anchor: dict[str, Any] | None, bpm: float):
    if not anchor or not chords or not isinstance(anchor.get("startSec"), (int, float)):
        return None, None
    target = float(anchor["startSec"])
    index = min(range(len(chords)), key=lambda i: abs(chords[i].start_sec - target))
    delta = abs(chords[index].start_sec - target)
    if delta > _tolerance_sec({"anchor": anchor}, bpm):
        return None, delta
    return index, delta


def _derive(track_id: str, base: TrackAnalysis, operations: list[dict[str, Any]]) -> tuple[TrackAnalysis, list[dict[str, Any]]]:
    grid_ops = [op for op in operations if op["type"] == "beatGrid.set"]
    other_ops = [op for op in operations if op["type"] != "beatGrid.set"]
    grid_override, resolutions = _make_grid(base, grid_ops)
    derived = base
    if grid_override is not None:
        cache_dir = settings.cache_dir / track_id
        stems_dir = cache_dir / "stems"
        guitar_file = "guitar.mp3" if (stems_dir / "guitar.mp3").is_file() else "other.mp3"
        stems = {name: stems_dir / filename for name, filename in (
            ("guitar", guitar_file), ("bass", "bass.mp3"), ("drums", "drums.mp3"))}
        missing = [name for name, path in stems.items() if not path.is_file()]
        if missing:
            raise FileNotFoundError(f"Cached stems unavailable: {', '.join(missing)}")
        source = cache_dir / "source.wav"
        feature_bundle = {}
        duration, rhythm, cents, key, chords, arrangement, key_details = analyze_stems(
            stems, base.meta.vocabulary or settings.chord_vocabulary,
            source_audio_path=source if source.is_file() else None,
            grid_override=grid_override, audio_hash=track_id, feature_bundle_out=feature_bundle,
        )
        if feature_bundle:
            try:
                write_feature_bundle(cache_dir, feature_bundle)
            except (OSError, ValueError) as exc:
                logger.warning("feature_bundle_write_failed track_id=%s reason=%s", track_id, exc)
        tuning = tuple(GUITAR_TUNING[string] for string in range(6, 0, -1))
        chords = [chord.model_copy(update={"fingering_frets": list(playable_voicing(
            chord.symbol, tuning, tuple(chord.fingering_frets)))}) for chord in chords]
        derived = base.model_copy(update={
            "meta": base.meta.model_copy(update={
                "duration_sec": duration, "bpm": rhythm.bpm,
                "time_signature": f"{rhythm.meter}/4", "suggested_capo": arrangement["capo"],
                "key": key, "reference_cents": cents, "chroma_key": key_details["chroma_key"],
                "chord_key": key_details["chord_key"], "key_source": key_details["key_source"],
                "chord_key_fit": key_details["chord_key_fit"],
            }),
            "beats": rhythm.beats, "bar_boundaries": rhythm.bars, "chords": chords,
            "arrangement": arrangement,
        })

    updated_chords = list(derived.chords)
    chord_owner: dict[int, str] = {}
    updated_notes = {"guitar": list(derived.notes.guitar), "bass": list(derived.notes.bass),
                     "guitar_rhythm": list(derived.notes.guitar_rhythm or [])}
    note_owner: dict[tuple[str, int], str] = {}
    active_loop_owner: str | None = None
    saved_loop_owners: dict[tuple[float, float], str] = {}
    bpm = max(1.0, derived.meta.bpm)
    for op in other_ops:
        kind, payload = op["type"], op["payload"]
        if kind in ("chord.set", "chord.repeatSet"):
            targets = payload.get("targets", []) if kind == "chord.repeatSet" else [op.get("anchor") or {}]
            if not targets:
                resolutions[op["opId"]] = _status(op, "unresolved", "No reviewed time ranges were stored.")
                continue
            symbol = payload.get("symbol")
            if not isinstance(symbol, str) or len(symbol) > 24 or not _CHORD.fullmatch(symbol):
                resolutions[op["opId"]] = _status(op, "unresolved", "Chord symbol is invalid.")
                continue
            pending = []
            failure = None
            for anchor in targets:
                index, delta = _find_chord(updated_chords, anchor, bpm)
                if index is None:
                    failure = "No chord matched every saved time range within half a beat."
                    break
                chord = updated_chords[index]
                start = payload.get("startSec", chord.start_sec) if kind == "chord.set" else chord.start_sec
                end = payload.get("endSec", chord.end_sec) if kind == "chord.set" else chord.end_sec
                if (not isinstance(start, (int, float)) or not isinstance(end, (int, float))
                        or not math.isfinite(start) or not math.isfinite(end)
                        or start < 0 or end <= start or end > derived.meta.duration_sec):
                    failure = "Corrected chord range is invalid."
                    break
                if ((index > 0 and start < updated_chords[index - 1].end_sec - 0.001)
                        or (index + 1 < len(updated_chords) and end > updated_chords[index + 1].start_sec + 0.001)):
                    failure = "Corrected chord range would overlap a neighboring chord."
                    break
                pending.append((index, delta, start, end))
            if failure:
                resolutions[op["opId"]] = _status(op, "unresolved", failure)
                continue
            for index, _, start, end in pending:
                previous_owner = chord_owner.get(index)
                if previous_owner:
                    for resolution in resolutions.values():
                        if resolution["opId"] == previous_owner:
                            resolution.update(status="superseded", message="A later chord edit replaced this time range.")
                chord = updated_chords[index]
                fingering = chord.fingering_frets
                if symbol != "N.C.":
                    tuning = tuple(GUITAR_TUNING[string] for string in range(6, 0, -1))
                    fingering = list(playable_voicing(symbol, tuning, tuple(fingering)))
                updated_chords[index] = chord.model_copy(update={
                    "symbol": symbol, "start_sec": start, "end_sec": end,
                    "fingering_frets": fingering, "confidence": 1.0,
                })
                chord_owner[index] = op["opId"]
            shifted = max((item[1] for item in pending), default=0.0) > 0.01
            resolutions[op["opId"]] = _status(op, "applied-shifted" if shifted else "applied")
        elif kind == "tab.set":
            instrument = payload.get("instrument", "guitar")
            if instrument not in ("guitar", "bass", "guitar_rhythm"):
                resolutions[op["opId"]] = _status(op, "unresolved", "Unknown note instrument.")
                continue
            anchor = op.get("anchor") or {}
            target = anchor.get("startSec")
            if not isinstance(target, (int, float)):
                resolutions[op["opId"]] = _status(op, "unresolved", "Note edit has no time anchor.")
                continue
            notes = updated_notes[instrument]
            source_id = payload.get("sourceId")
            action = payload.get("action", "replace")
            if action not in ("add", "replace", "delete"):
                resolutions[op["opId"]] = _status(op, "unresolved", "Unknown tab edit action.")
                continue
            candidates = [i for i, note in enumerate(notes) if note.id == source_id] if source_id else []
            if action != "add" and not candidates and notes:
                candidates = [min(range(len(notes)), key=lambda i: abs(notes[i].start_sec - target))]
            index = candidates[0] if candidates else None
            delta = abs(notes[index].start_sec - target) if index is not None else None
            if index is not None and delta is not None and delta > _tolerance_sec(op, bpm):
                resolutions[op["opId"]] = _status(op, "unresolved", "Matched note shifted beyond half a beat.")
                continue
            replacement = payload.get("note")
            if action == "add" and replacement is None:
                resolutions[op["opId"]] = _status(op, "unresolved", "A new note edit has no note data.")
                continue
            if action != "add" and index is None:
                resolutions[op["opId"]] = _status(op, "unresolved", "No note matched the saved time anchor.")
                continue
            if action == "delete":
                notes.pop(index)
            else:
                try:
                    note = NoteEvent.model_validate(replacement)
                except Exception:
                    resolutions[op["opId"]] = _status(op, "unresolved", "Edited note data is invalid.")
                    continue
                if (not math.isfinite(note.start_sec) or not math.isfinite(note.end_sec)
                        or note.start_sec < 0 or note.end_sec <= note.start_sec
                        or note.end_sec > derived.meta.duration_sec):
                    resolutions[op["opId"]] = _status(op, "unresolved", "Edited note time is outside this recording.")
                    continue
                if index is None:
                    notes.append(note)
                else:
                    previous_owner = note_owner.get((instrument, index))
                    if previous_owner:
                        for resolution in resolutions.values():
                            if resolution["opId"] == previous_owner:
                                resolution.update(status="superseded", message="A later tab edit replaced this note.")
                    notes[index] = note
                    note_owner[(instrument, index)] = op["opId"]
            resolutions[op["opId"]] = _status(
                op, "applied-shifted" if delta is not None and delta > 0.01 else "applied")
        elif kind == "loop.set":
            start, end = payload.get("startSec"), payload.get("endSec")
            if payload.get("clear") is True and payload.get("enabled") is False:
                if active_loop_owner:
                    for resolution in resolutions.values():
                        if resolution["opId"] == active_loop_owner:
                            resolution.update(status="superseded", message="A later loop edit replaced this active loop.")
                active_loop_owner = op["opId"]
                resolutions[op["opId"]] = _status(op, "applied")
            elif (isinstance(start, (int, float)) and isinstance(end, (int, float))
                    and 0 <= start < end <= derived.meta.duration_sec):
                if payload.get("saved") is True or payload.get("saved") is False:
                    key = (round(float(start), 3), round(float(end), 3))
                    previous = saved_loop_owners.get(key)
                    if previous:
                        for resolution in resolutions.values():
                            if resolution["opId"] == previous:
                                resolution.update(status="superseded", message="A later saved-loop edit replaced this range.")
                    saved_loop_owners[key] = op["opId"]
                else:
                    if active_loop_owner:
                        for resolution in resolutions.values():
                            if resolution["opId"] == active_loop_owner:
                                resolution.update(status="superseded", message="A later loop edit replaced this active loop.")
                    active_loop_owner = op["opId"]
                resolutions[op["opId"]] = _status(op, "applied")
            else:
                resolutions[op["opId"]] = _status(op, "unresolved", "Loop time range is outside this recording.")

    derived = derived.model_copy(update={
        "chords": updated_chords,
        "notes": derived.notes.model_copy(update={
            "guitar": updated_notes["guitar"], "bass": updated_notes["bass"],
            "guitar_rhythm": updated_notes["guitar_rhythm"] or None,
        }),
    })
    ordered = [resolutions[op["opId"]] for op in operations if op["opId"] in resolutions]
    return derived, ordered


def derive_track(track_id: str, base: TrackAnalysis, raw_ops: list[EditOperation]) -> dict[str, Any]:
    effective, warnings = effective_operations(raw_ops)
    effective_hash = hashlib.sha256(_stable_json(effective)).hexdigest()
    cache_key = hashlib.sha256(f"{track_id}:{effective_hash}".encode("ascii")).hexdigest()
    target = settings.cache_dir / track_id / "derived" / f"{cache_key}.json"
    if target.is_file():
        try:
            cached = json.loads(target.read_text(encoding="utf-8"))
            if (cached.get("cacheKey") == cache_key
                    and cached.get("effectiveOperationsHash") == effective_hash):
                cached["warnings"] = list(dict.fromkeys(cached.get("warnings", []) + warnings))
                return cached
        except (OSError, ValueError):
            pass
    analysis, resolutions = _derive(track_id, base, effective)
    result = {
        "analysis": analysis.model_dump(mode="json"),
        "cacheKey": cache_key,
        "effectiveOperationsHash": effective_hash,
        "resolutions": resolutions,
        "warnings": warnings,
    }
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, temp_name = tempfile.mkstemp(prefix=f".{cache_key}.", suffix=".tmp", dir=target.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(result, handle, ensure_ascii=False, separators=(",", ":"))
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, target)
    finally:
        try:
            os.unlink(temp_name)
        except FileNotFoundError:
            pass
    return result


def invalidate_derived_cache(track_id: str) -> None:
    """Derived analyses are disposable and are cleared when the base is replaced."""
    import shutil

    shutil.rmtree(settings.cache_dir / track_id / "derived", ignore_errors=True)
