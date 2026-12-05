# Chord X-Ray edit overlay schema

Version 1 stores user changes as an append-only operation log. The cached `analysis.json` is the immutable base; an edited view is resolved against that base and stored as a rebuildable derived result.

## Track document

```json
{
  "schemaVersion": 1,
  "audioHash": "<64-character SHA-256 of the source audio>",
  "revision": 4,
  "operations": []
}
```

`revision` is a concurrency token only. A derived cache key is `SHA256(audioHash + ":" + canonical-json(effectiveOperations))`; revision is deliberately excluded. Canonical JSON sorts object keys, uses compact separators, and preserves operation order.

Every operation has `opId`, `groupId`, `type`, `createdAt`, optional `anchor`, and a type-specific `payload`. All operations in one multi-part edit share a `groupId`. Bar numbers are never edit anchors.

## Operations and history

- `beatGrid.set` stores sparse corrections only: optional `meter` (3 or 4), `beatOneTimeSec`, `tempoDeltaBpm`, and `anchorDeltas` (`{timeSec, deltaSec}`). The full beat array is produced only in the derived analysis.
- `chord.set` anchors a chord edit at a time range and stores the selected symbol and optional corrected boundaries.
- `chord.repeatSet` stores only the reviewed target time ranges for the repeat edit in one operation/group. The review preview lets the user exclude individual bars before this operation is appended; the backend does not expand the repeat targets on its own.
- `tab.set` anchors a note edit to audio time and stores the note/instrument change.
- `loop.set` anchors loop start/end to audio time; clearing an active loop is an explicit `{clear: true, enabled: false}` operation.
- `history.undo` stores `payload.targetGroupId` and makes that whole edit group inactive.
- `history.redo` stores `payload.targetUndoOpId` and reactivates the group for the top unmatched undo. Undo/redo uses a last-in, first-out stack. A new edit clears the redo stack; stale or out-of-order redo entries are ignored with a warning. Both are new log entries. No operation is deleted or rewritten.

The fold reads the log in order. Edit groups start active. An undo makes its target inactive; a valid redo of the top unmatched undo makes it active again. A later undo can undo the same group again. Operations in an inactive group are not effective, but remain in the log for history and export.

The bar review uses calibrated confidence only when every chord event contributing to a bar has a calibrated value; otherwise it shows the duration-weighted raw value. It displays up to three stored verification/decoder alternatives. A one-bar choice is a `chord.set`; a reviewed multi-bar choice is one `chord.repeatSet` operation. Each edited bar can undo the operation group that changed it.

## Reanalysis and resolution

After reanalysis, resolve effective `beatGrid.set` operations first and build a derived beat grid. Resolve chord, tab, and loop operations against that derived analysis afterward. An anchor uses the nearest matching event only within `toleranceBeats`, defaulting to half a beat (`30 / BPM` seconds). A match at the original time is `applied`; a match shifted within tolerance is `applied-shifted`; no match is `unresolved`; a later edit replacing the same target is `superseded`. Unresolved operations stay in the log and are listed for the user. They are never discarded or moved to another event.

Tab `NoteEvent` timestamps remain audio seconds and are not moved when a beat grid changes. The fretboard and tab editor compare those times with the audio playhead. Strumming uses guitar onset times folded onto the active beat/bar grid, so a grid edit rebuilds strumming from the cached stems and recomputes its bar slots.

## Rebuildable feature bundle

Downstream analysis stores `features/v1/<featureKey>.json` beside the immutable analysis. Version 1 contains beat-synchronous chroma, bar chroma and energy, and guitar onset times and strengths. Its key includes the audio hash, canonical grid fingerprint, and guitar-stem content hash. Writes are atomic. A missing, invalid, or stale bundle is recomputed from the cached stems; the audio is not separated again. Feature files stay inside the track cache directory, so normal size/age eviction and track deletion remove them with the analysis.

## IndexedDB, concurrency, and migration

The browser database is `chord-xray-edit-overlay`, IndexedDB schema version 1. A `tracks` object store is keyed by `audioHash`; each record contains the track document and migration report. Appends run in a read/write transaction against the latest record, optionally checking an expected revision. Successful writes broadcast the new revision to other tabs. The log is append-only.

Migration reads the current `chord-xray:practice:<trackId>` and `chord-xray:repeat-edits:<trackId>` localStorage values. Chord, tab, and loop edits become time-anchored operations where source times are available. Legacy repeat edits keyed by progression signature and slot are mapped to matching repeat time ranges when possible; otherwise they remain listed as `legacy-unapplied`. The migration report shows migrated and not-migrated counts. LocalStorage originals are kept; removal is allowed only after a later verified read-back migration.

## Import/export safety

Exports are JSON for one `audioHash`. Import accepts at most 2 MiB and 10,000 operations, requires schema version 1 and an exact audio-hash match, validates known operation fields, and remaps imported operation/group IDs. Unknown operation types are skipped with a warning. Imported values are parsed as data and never executed.

## Backend derivation and legacy bases

`POST /api/tracks/{trackId}/derive` accepts the versioned document, verifies `audioHash`, resolves the effective operation log, and returns `{analysis, cacheKey, effectiveOperationsHash, resolutions, warnings}`. It never overwrites `analysis.json`. Derived JSON is written atomically under the track's `derived/` directory and can be deleted and rebuilt. Cache eviction removes derived results and feature bundles with their track.

Existing analyses without provenance receive a separate `base-provenance.json` marker with `kind: "legacy-base"` and `gridEditHistory: "unknown"`. This marker does not alter the cached analysis. New worker analyses receive `kind: "base-v1"`.
