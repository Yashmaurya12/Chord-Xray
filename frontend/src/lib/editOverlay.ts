import type { NoteEvent, TrackAnalysis } from "@/types/analysis";

export const EDIT_SCHEMA_VERSION = 1 as const;
export const EDIT_DB_NAME = "chord-xray-edit-overlay";
export const EDIT_DB_VERSION = 1;
export const EDIT_MAX_IMPORT_BYTES = 2 * 1024 * 1024;
export const EDIT_MAX_OPERATIONS = 10_000;

export type EditOperationType =
  | "beatGrid.set" | "chord.set" | "chord.repeatSet" | "tab.set" | "loop.set"
  | "history.undo" | "history.redo";

export interface EditAnchor {
  startSec?: number;
  endSec?: number;
  beatIndexHint?: number;
  toleranceBeats?: number;
}

export interface EditOperation {
  opId: string;
  groupId: string;
  type: EditOperationType;
  createdAt: string;
  anchor?: EditAnchor;
  payload: Record<string, unknown>;
}

export interface EditOperationInput {
  type: EditOperationType;
  anchor?: EditAnchor;
  payload: Record<string, unknown>;
  groupId?: string;
  opId?: string;
  createdAt?: string;
}

export interface LegacyUnappliedEdit {
  key: string;
  reason: string;
}

export interface MigrationReport {
  sourceKey: string;
  migratedCount: number;
  notMigratedCount: number;
  completedAt: string;
  originalsRetained: true;
}

export interface TrackEditDocument {
  schemaVersion: typeof EDIT_SCHEMA_VERSION;
  audioHash: string;
  revision: number;
  operations: EditOperation[];
  legacyUnapplied: LegacyUnappliedEdit[];
  migration?: MigrationReport;
}

export interface ImportResult {
  document: TrackEditDocument;
  warnings: string[];
  importedCount: number;
}

export interface EditResolution {
  opId: string;
  groupId: string;
  status: "applied" | "applied-shifted" | "unresolved" | "superseded";
  message?: string | null;
}

const KNOWN_TYPES = new Set<EditOperationType>([
  "beatGrid.set", "chord.set", "chord.repeatSet", "tab.set", "loop.set", "history.undo", "history.redo",
]);
const EDIT_TYPES = new Set<EditOperationType>(["beatGrid.set", "chord.set", "chord.repeatSet", "tab.set", "loop.set"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function id(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function blankDocument(audioHash: string): TrackEditDocument {
  return { schemaVersion: EDIT_SCHEMA_VERSION, audioHash, revision: 0, operations: [], legacyUnapplied: [] };
}

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") return Promise.reject(new Error("IndexedDB is unavailable in this browser."));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(EDIT_DB_NAME, EDIT_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("tracks")) db.createObjectStore("tracks", { keyPath: "audioHash" });
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("Could not open edit storage."));
  });
}

export async function readTrackEdits(audioHash: string): Promise<TrackEditDocument> {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("tracks", "readonly");
      const request = tx.objectStore("tracks").get(audioHash);
      request.onsuccess = () => resolve(request.result ?? blankDocument(audioHash));
      request.onerror = () => reject(request.error ?? new Error("Could not read saved edits."));
      tx.onabort = () => reject(tx.error ?? new Error("Could not read saved edits."));
    });
  } finally {
    db.close();
  }
}

export async function appendEditGroup(
  audioHash: string,
  inputs: EditOperationInput[],
  options: { expectedRevision?: number; migration?: MigrationReport; legacyUnapplied?: LegacyUnappliedEdit[] } = {},
): Promise<TrackEditDocument> {
  if (!inputs.length && !options.migration) return readTrackEdits(audioHash);
  const groupId = inputs[0]?.groupId ?? id();
  const additions: EditOperation[] = inputs.map((input) => ({
    opId: input.opId ?? id(), groupId: input.groupId ?? groupId, type: input.type, createdAt: input.createdAt ?? new Date().toISOString(),
    ...(input.anchor ? { anchor: { toleranceBeats: 0.5, ...input.anchor } } : {}),
    payload: structuredClone(input.payload),
  }));
  const db = await openDatabase();
  let next: TrackEditDocument | undefined;
  try {
    next = await new Promise<TrackEditDocument>((resolve, reject) => {
      const tx = db.transaction("tracks", "readwrite");
      const store = tx.objectStore("tracks");
      const request = store.get(audioHash);
      let conflict: Error | undefined;
      request.onsuccess = () => {
        const current: TrackEditDocument = request.result ?? blankDocument(audioHash);
        if (options.migration && current.migration?.sourceKey === options.migration.sourceKey) {
          next = current;
          return;
        }
        if (options.expectedRevision !== undefined && current.revision !== options.expectedRevision) {
          conflict = new Error(`Edit history changed in another tab (expected revision ${options.expectedRevision}, found ${current.revision}).`);
          tx.abort();
          return;
        }
        const migration = options.migration ?? current.migration;
        const legacyUnapplied = options.legacyUnapplied
          ? [...new Map([...(current.legacyUnapplied ?? []), ...options.legacyUnapplied].map((item) => [item.key, item])).values()]
          : current.legacyUnapplied ?? [];
        next = {
          schemaVersion: EDIT_SCHEMA_VERSION, audioHash, revision: current.revision + (additions.length ? 1 : 0),
          operations: [...current.operations, ...additions], legacyUnapplied, ...(migration ? { migration } : {}),
        };
        store.put(next);
      };
      request.onerror = () => { conflict ??= request.error ?? new Error("Could not read edit history."); tx.abort(); };
      tx.oncomplete = () => resolve(next ?? blankDocument(audioHash));
      tx.onabort = () => reject(conflict ?? tx.error ?? new Error("Edit history update was cancelled."));
      tx.onerror = () => reject(conflict ?? tx.error ?? new Error("Could not save edit history."));
    });
  } finally {
    db.close();
  }
  if (typeof BroadcastChannel !== "undefined" && next) {
    const channel = new BroadcastChannel(`${EDIT_DB_NAME}:changes`);
    channel.postMessage({ audioHash, revision: next.revision });
    channel.close();
  }
  return next;
}

export function subscribeToEditChanges(audioHash: string, callback: (revision: number) => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => undefined;
  const channel = new BroadcastChannel(`${EDIT_DB_NAME}:changes`);
  channel.onmessage = (event: MessageEvent<{ audioHash?: string; revision?: number }>) => {
    if (event.data?.audioHash === audioHash && Number.isInteger(event.data.revision)) callback(event.data.revision!);
  };
  return () => channel.close();
}

export function foldEffectiveOperations(operations: EditOperation[]): EditOperation[] {
  const active = new Map<string, boolean>();
  const latestUndo = new Map<string, string>();
  const undoToGroup = new Map<string, string>();
  const redoStack: string[] = [];
  for (const operation of operations) {
    if (EDIT_TYPES.has(operation.type)) {
      active.set(operation.groupId, active.get(operation.groupId) ?? true);
      redoStack.length = 0;
      continue;
    }
    if (operation.type === "history.undo") {
      const target = operation.payload.targetGroupId;
      if (typeof target === "string" && active.get(target) === true) {
        active.set(target, false);
        latestUndo.set(target, operation.opId);
        undoToGroup.set(operation.opId, target);
        redoStack.push(operation.opId);
      }
      continue;
    }
    if (operation.type === "history.redo") {
      const undoId = operation.payload.targetUndoOpId;
      if (typeof undoId === "string") {
        const target = undoToGroup.get(undoId);
        if (target && redoStack.at(-1) === undoId && latestUndo.get(target) === undoId && active.get(target) === false) {
          active.set(target, true);
          latestUndo.delete(target);
          redoStack.pop();
        }
      }
    }
  }
  return operations.filter((operation) => EDIT_TYPES.has(operation.type) && active.get(operation.groupId) !== false);
}

export interface EditHistoryEntry {
  groupId: string;
  label: string;
  operationCount: number;
  createdAt: string;
  active: boolean;
}

export function editHistoryState(operations: EditOperation[]) {
  const active = new Map<string, boolean>();
  const latestUndo = new Map<string, string>();
  const undoToGroup = new Map<string, string>();
  const groups = new Map<string, EditHistoryEntry>();
  const redoStack: string[] = [];

  for (const operation of operations) {
    if (EDIT_TYPES.has(operation.type)) {
      active.set(operation.groupId, active.get(operation.groupId) ?? true);
      redoStack.length = 0;
      const entry = groups.get(operation.groupId) ?? {
        groupId: operation.groupId,
        label: operation.type,
        operationCount: 0,
        createdAt: operation.createdAt,
        active: true,
      };
      entry.operationCount += 1;
      entry.createdAt = operation.createdAt;
      if (entry.label === operation.type && entry.operationCount > 1) entry.label = "Grouped edit";
      else if (entry.operationCount === 1) entry.label = operation.type;
      groups.set(operation.groupId, entry);
    } else if (operation.type === "history.undo") {
      const target = operation.payload.targetGroupId;
      if (typeof target === "string" && active.get(target) === true) {
        active.set(target, false);
        latestUndo.set(target, operation.opId);
        undoToGroup.set(operation.opId, target);
        redoStack.push(operation.opId);
      }
    } else if (operation.type === "history.redo") {
      const undoId = operation.payload.targetUndoOpId;
      const target = typeof undoId === "string" ? undoToGroup.get(undoId) : undefined;
      if (target && redoStack.at(-1) === undoId && latestUndo.get(target) === undoId && active.get(target) === false) {
        active.set(target, true);
        latestUndo.delete(target);
        redoStack.pop();
      }
    }
  }

  for (const [groupId, entry] of groups) entry.active = active.get(groupId) !== false;
  const entries = [...groups.values()].reverse();
  const undoGroupId = entries.find((entry) => entry.active)?.groupId;
  return { entries, undoGroupId, redoUndoOpId: redoStack.at(-1) };
}

export function exportTrackEdits(document: TrackEditDocument): string {
  return JSON.stringify({ ...document, exportedAt: new Date().toISOString() }, null, 2);
}

function validateImportedOperation(value: unknown): EditOperation | null {
  if (!isRecord(value) || typeof value.opId !== "string" || typeof value.groupId !== "string"
      || typeof value.type !== "string" || typeof value.createdAt !== "string" || !isRecord(value.payload)) return null;
  if (!KNOWN_TYPES.has(value.type as EditOperationType)) return null;
  const operationKeys = new Set(["opId", "groupId", "type", "createdAt", "anchor", "payload"]);
  if (Object.keys(value).some((key) => !operationKeys.has(key))) return null;
  if (value.anchor !== undefined && value.anchor !== null) {
    if (!isRecord(value.anchor)) return null;
    const anchorKeys = new Set(["startSec", "endSec", "beatIndexHint", "toleranceBeats"]);
    if (Object.keys(value.anchor).some((key) => !anchorKeys.has(key))) return null;
    for (const key of ["startSec", "endSec", "beatIndexHint", "toleranceBeats"] as const) {
      const field = value.anchor[key];
      if (field !== undefined && (typeof field !== "number" || !Number.isFinite(field) || field < 0)) return null;
    }
    const tolerance = value.anchor.toleranceBeats;
    if (typeof tolerance === "number" && tolerance > 2) return null;
    if (value.anchor.beatIndexHint !== undefined && !Number.isInteger(value.anchor.beatIndexHint)) return null;
  }
  if (value.opId.length > 100 || value.groupId.length > 100 || value.createdAt.length > 64) return null;
  const p = value.payload;
  const payloadKeys: Record<string, string[]> = {
    "beatGrid.set": ["meter", "beatOneTimeSec", "tempoDeltaBpm", "anchorDeltas"],
    "chord.set": ["symbol", "sourceSymbol", "startSec", "endSec"],
    "chord.repeatSet": ["symbol", "sourceSymbol", "targets", "signature", "slot"],
    "tab.set": ["instrument", "sourceId", "sourceMidi", "rhythm", "vocabulary", "note", "action"],
    "loop.set": ["enabled", "startSec", "endSec", "saved", "label", "clear"],
    "history.undo": ["targetGroupId"], "history.redo": ["targetUndoOpId"],
  };
  if (Object.keys(p).some((key) => !payloadKeys[value.type as EditOperationType].includes(key))) return null;
  const finite = (item: unknown): item is number => typeof item === "number" && Number.isFinite(item) && item >= 0;
  if (value.type === "beatGrid.set") {
    if ((p.meter !== undefined && p.meter !== 3 && p.meter !== 4)
        || (p.beatOneTimeSec !== undefined && !finite(p.beatOneTimeSec))
        || (p.tempoDeltaBpm !== undefined && (typeof p.tempoDeltaBpm !== "number" || !Number.isFinite(p.tempoDeltaBpm)))
        || (p.anchorDeltas !== undefined && (!Array.isArray(p.anchorDeltas) || p.anchorDeltas.length > 2000
          || p.anchorDeltas.some((delta) => !isRecord(delta) || !finite(delta.timeSec)
            || typeof delta.deltaSec !== "number" || !Number.isFinite(delta.deltaSec))))) return null;
  } else if (value.type === "chord.set") {
    if (typeof p.symbol !== "string" || p.symbol.length > 24
        || (p.sourceSymbol !== undefined && typeof p.sourceSymbol !== "string")
        || (p.startSec !== undefined && !finite(p.startSec)) || (p.endSec !== undefined && !finite(p.endSec))) return null;
  } else if (value.type === "chord.repeatSet") {
    if (typeof p.symbol !== "string" || p.symbol.length > 24 || !Array.isArray(p.targets) || p.targets.length > 500
        || p.targets.some((target) => {
          if (!isRecord(target)) return true;
          const start = target.startSec, end = target.endSec;
          return !finite(start) || !finite(end) || (typeof start === "number" && typeof end === "number" && end <= start);
        })) return null;
  } else if (value.type === "tab.set") {
    if (p.instrument !== undefined && !["guitar", "guitar_rhythm", "bass"].includes(String(p.instrument))) return null;
    if (p.sourceId !== undefined && typeof p.sourceId !== "string") return null;
    if (p.note !== null && p.note !== undefined && !isRecord(p.note)) return null;
    if (p.action !== undefined && !["add", "replace", "delete"].includes(String(p.action))) return null;
    if (p.rhythm !== undefined && typeof p.rhythm !== "boolean") return null;
    if (p.vocabulary !== undefined && typeof p.vocabulary !== "string") return null;
    if (p.sourceMidi !== undefined && (!finite(p.sourceMidi) || !Number.isInteger(p.sourceMidi) || p.sourceMidi > 127)) return null;
    if ((p.action === "add" || p.action === "replace") && !isRecord(p.note)) return null;
    if (p.action === "delete" && p.note !== null) return null;
    if (isRecord(p.note)) {
      const note = p.note;
      if (typeof note.id !== "string" || typeof note.pitch_name !== "string"
          || !finite(note.start_sec) || !finite(note.end_sec) || note.end_sec <= note.start_sec
          || !finite(note.midi) || !Number.isInteger(note.midi) || note.midi > 127
          || typeof note.string !== "number" || !Number.isInteger(note.string) || note.string < 1 || note.string > 6
          || typeof note.fret !== "number" || !Number.isInteger(note.fret) || note.fret < 0 || note.fret > 24
          || typeof note.velocity !== "number" || !Number.isFinite(note.velocity) || note.velocity < 0 || note.velocity > 1) return null;
    }
  } else if (value.type === "loop.set") {
    const start = p.startSec, end = p.endSec;
    const clear = p.clear === true;
    if (typeof p.enabled !== "boolean" || (clear
        ? p.enabled || (start !== undefined && !finite(start)) || (end !== undefined && !finite(end))
        : !finite(start) || !finite(end) || (typeof start === "number" && typeof end === "number" && end <= start))
        || (p.saved !== undefined && typeof p.saved !== "boolean")) return null;
  } else if (value.type === "history.undo" && typeof p.targetGroupId !== "string") return null;
  else if (value.type === "history.redo" && typeof p.targetUndoOpId !== "string") return null;
  return value as unknown as EditOperation;
}

export async function importTrackEdits(text: string, expectedAudioHash: string): Promise<ImportResult> {
  if (new TextEncoder().encode(text).byteLength > EDIT_MAX_IMPORT_BYTES) throw new Error("Import file is larger than 2 MiB.");
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error("Import file is not valid JSON."); }
  if (!isRecord(parsed) || parsed.schemaVersion !== EDIT_SCHEMA_VERSION || parsed.audioHash !== expectedAudioHash) {
    throw new Error("This edit file does not match this track or schema version.");
  }
  const documentKeys = new Set(["schemaVersion", "audioHash", "revision", "operations", "legacyUnapplied", "migration", "exportedAt"]);
  if (Object.keys(parsed).some((key) => !documentKeys.has(key))
      || !Number.isInteger(parsed.revision) || (parsed.revision as number) < 0) {
    throw new Error("Import file has invalid document fields.");
  }
  if (!Array.isArray(parsed.operations) || parsed.operations.length > EDIT_MAX_OPERATIONS) {
    throw new Error("Import file has too many or invalid operations.");
  }
  const warnings: string[] = [];
  const operationIds = new Map<string, string>();
  const groupIds = new Map<string, string>();
  const accepted: EditOperation[] = [];
  for (const raw of parsed.operations) {
    if (isRecord(raw) && typeof raw.type === "string" && !KNOWN_TYPES.has(raw.type as EditOperationType)) {
      warnings.push(`Ignored unknown operation type: ${raw.type}`);
      continue;
    }
    const validated = validateImportedOperation(raw);
    if (!validated) { warnings.push("Ignored an operation with invalid fields."); continue; }
    if (!operationIds.has(validated.opId)) operationIds.set(validated.opId, id());
    if (!groupIds.has(validated.groupId)) groupIds.set(validated.groupId, id());
    const payload = { ...validated.payload };
    if (validated.type === "history.undo") {
      const target = payload.targetGroupId;
      if (typeof target !== "string" || !groupIds.has(target)) { warnings.push("Skipped an undo with an unknown target group."); continue; }
      payload.targetGroupId = groupIds.get(target)!;
    } else if (validated.type === "history.redo") {
      const target = payload.targetUndoOpId;
      if (typeof target !== "string" || !operationIds.has(target)) { warnings.push("Skipped a redo with an unknown target undo."); continue; }
      payload.targetUndoOpId = operationIds.get(target)!;
    }
    accepted.push({ ...validated, opId: operationIds.get(validated.opId)!, groupId: groupIds.get(validated.groupId)!, payload });
  }
  if (accepted.length) {
    const document = await appendEditGroup(expectedAudioHash, accepted.map((op) => ({
      type: op.type, anchor: op.anchor, payload: op.payload, groupId: op.groupId, opId: op.opId, createdAt: op.createdAt,
    })), { legacyUnapplied: Array.isArray(parsed.legacyUnapplied)
      ? parsed.legacyUnapplied.filter((item): item is LegacyUnappliedEdit => isRecord(item)
        && typeof item.key === "string" && typeof item.reason === "string") : undefined });
    return { document, warnings, importedCount: accepted.length };
  }
  return { document: await readTrackEdits(expectedAudioHash), warnings, importedCount: 0 };
}

function parseJson(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return isRecord(value) ? value : {};
  } catch { return {}; }
}

function localHash(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function chordAnchor(chord: TrackAnalysis["chords"][number]) {
  return { startSec: chord.start_sec, endSec: chord.end_sec, toleranceBeats: 0.5 };
}

export async function migrateLegacyEdits(audioHash: string, analysis: TrackAnalysis): Promise<TrackEditDocument> {
  const current = await readTrackEdits(audioHash);
  if (current.migration) return current;
  const practiceKey = `chord-xray:practice:${audioHash}`;
  const repeatKey = `chord-xray:repeat-edits:${audioHash}`;
  const practiceRaw = localStorage.getItem(practiceKey);
  const repeatRaw = localStorage.getItem(repeatKey);
  const legacy = parseJson(practiceRaw);
  const repeatEdits = parseJson(repeatRaw);
  const sourceKey = `localStorage-v1:${localHash(`${practiceRaw ?? ""}\n${repeatRaw ?? ""}`)}`;
  const inputs: EditOperationInput[] = [];
  const unresolved: LegacyUnappliedEdit[] = [];
  const newGroup = () => id();

  const corrections = isRecord(legacy.corrections) ? legacy.corrections : {};
  for (const [key, value] of Object.entries(corrections)) {
    if (!isRecord(value) || typeof value.symbol !== "string") { unresolved.push({ key, reason: "Invalid legacy chord correction." }); continue; }
    const chord = analysis.chords.find((item) => [item.start_sec, item.end_sec, item.symbol].join(":") === key);
    if (!chord) { unresolved.push({ key, reason: "Original chord time could not be matched." }); continue; }
    inputs.push({ type: "chord.set", groupId: newGroup(), anchor: chordAnchor(chord),
      payload: { sourceSymbol: chord.symbol, symbol: value.symbol,
        startSec: typeof value.start_sec === "number" ? value.start_sec : chord.start_sec,
        endSec: typeof value.end_sec === "number" ? value.end_sec : chord.end_sec } });
  }

  const tabEdits = isRecord(legacy.tabEdits) ? legacy.tabEdits : {};
  for (const [key, value] of Object.entries(tabEdits)) {
    const parts = key.split(":");
    const vocabulary = parts[0] ?? "legacy";
    const rhythm = parts[1] === "rhythm";
    const instrument = rhythm && analysis.notes.guitar_rhythm ? "guitar_rhythm" : "guitar";
    const sourceId = parts[2] && !parts[2].startsWith("user-") ? parts[2] : undefined;
    const note = isRecord(value) ? value as unknown as NoteEvent : null;
    const source = [...analysis.notes.guitar, ...(analysis.notes.guitar_rhythm ?? [])]
      .find((item) => item.id === sourceId || (parts.length >= 5 && item.id === parts[2]
        && item.start_sec === Number(parts[3]) && item.midi === Number(parts[4])));
    const anchorTime = source?.start_sec ?? note?.start_sec;
    if (anchorTime === undefined) { unresolved.push({ key, reason: "Legacy tab edit has no recoverable audio time." }); continue; }
    inputs.push({ type: "tab.set", groupId: newGroup(), anchor: { startSec: anchorTime, toleranceBeats: 0.5 },
      payload: { instrument, sourceId: source?.id, sourceMidi: source?.midi, rhythm, vocabulary, note,
        action: source ? note ? "replace" : "delete" : "add" } });
  }

  const savedLoop = legacy.loop;
  if (isRecord(savedLoop) && typeof savedLoop.startSec === "number" && typeof savedLoop.endSec === "number") {
    inputs.push({ type: "loop.set", groupId: newGroup(),
      anchor: { startSec: savedLoop.startSec, endSec: savedLoop.endSec, toleranceBeats: 0.5 },
      payload: { startSec: savedLoop.startSec, endSec: savedLoop.endSec, enabled: savedLoop.enabled === true } });
  } else if (savedLoop !== undefined && savedLoop !== null) {
    unresolved.push({ key: "loop", reason: "Legacy loop has no recoverable start and end times." });
  }
  const savedLoops = Array.isArray(legacy.savedLoops) ? legacy.savedLoops : [];
  for (const [index, loop] of savedLoops.entries()) {
    if (!isRecord(loop) || typeof loop.startSec !== "number" || typeof loop.endSec !== "number") {
      unresolved.push({ key: `savedLoops:${index}`, reason: "Legacy saved loop has invalid times." }); continue;
    }
    inputs.push({ type: "loop.set", groupId: newGroup(),
      anchor: { startSec: loop.startSec, endSec: loop.endSec, toleranceBeats: 0.5 },
      payload: { startSec: loop.startSec, endSec: loop.endSec, enabled: true, saved: true, label: `Saved loop ${index + 1}` } });
  }

  const arrangement = analysis.arrangement;
  const signature = arrangement?.progression.map((item) => item.chord).join("|");
  const boundaries = arrangement?.change_boundaries?.length ? arrangement.change_boundaries : analysis.bar_boundaries ?? [];
  const repeatStarts = arrangement?.repeat_starts ?? [];
  for (const [key, value] of Object.entries(repeatEdits)) {
    const match = /^(.*):(\d+)$/.exec(key);
    const slot = match ? Number(match[2]) : -1;
    if (!match || !signature || match[1] !== signature || slot < 0 || slot >= arrangement!.progression.length
        || typeof value !== "string") {
      unresolved.push({ key, reason: "legacy-unapplied: progression signature or slot no longer matches." }); continue;
    }
    const targets = repeatStarts.flatMap((bar) => {
      const startSec = boundaries[bar + slot], endSec = boundaries[bar + slot + 1];
      return startSec !== undefined && endSec !== undefined && endSec > startSec ? [{ startSec, endSec }] : [];
    });
    if (!targets.length) { unresolved.push({ key, reason: "legacy-unapplied: repeat time ranges could not be rebuilt." }); continue; }
    inputs.push({ type: "chord.repeatSet", groupId: newGroup(),
      anchor: { startSec: targets[0].startSec, endSec: targets[0].endSec, toleranceBeats: 0.5 },
      payload: { signature, slot, sourceSymbol: arrangement!.progression[slot].chord, symbol: value, targets } });
  }

  const migration: MigrationReport = {
    sourceKey, migratedCount: inputs.length, notMigratedCount: unresolved.length,
    completedAt: new Date().toISOString(), originalsRetained: true,
  };
  const saved = await appendEditGroup(audioHash, inputs, { migration, legacyUnapplied: unresolved });
  const verified = await readTrackEdits(audioHash);
  if (verified.migration?.sourceKey !== sourceKey || verified.operations.length !== saved.operations.length) {
    throw new Error("Edit migration could not be verified; the original browser data was kept.");
  }
  return verified;
}

export function projectEditsToLegacyView(document: TrackEditDocument, analysis: TrackAnalysis) {
  const corrections: Record<string, { symbol: string; start_sec: number; end_sec: number }> = {};
  const tabEdits: Record<string, NoteEvent | null> = {};
  let loop: { enabled: boolean; startSec: number | null; endSec: number | null } | undefined;
  const savedLoops: Array<{ enabled: boolean; startSec: number | null; endSec: number | null }> = [];
  const operations = foldEffectiveOperations(document.operations);
  for (const operation of operations) {
    const { type, payload, anchor } = operation;
    if (type === "chord.set" || type === "chord.repeatSet") {
      const sourceSymbol = typeof payload.sourceSymbol === "string" ? payload.sourceSymbol : "";
      const targets = type === "chord.repeatSet" && Array.isArray(payload.targets)
        ? payload.targets.filter(isRecord) : [anchor ?? {}];
      for (const target of targets) {
        const start = typeof target.startSec === "number" ? target.startSec : anchor?.startSec;
        if (start === undefined) continue;
        const base = analysis.chords.find((item) => Math.abs(item.start_sec - start) <= 0.02
          && (!sourceSymbol || item.symbol === sourceSymbol));
        if (!base || typeof payload.symbol !== "string") continue;
        corrections[[base.start_sec, base.end_sec, base.symbol].join(":")] = {
          symbol: payload.symbol,
          start_sec: typeof payload.startSec === "number" ? payload.startSec : base.start_sec,
          end_sec: typeof payload.endSec === "number" ? payload.endSec : base.end_sec,
        };
      }
    } else if (type === "tab.set") {
      const rhythm = payload.rhythm === true;
      const vocabulary = typeof payload.vocabulary === "string" ? payload.vocabulary : analysis.meta.vocabulary ?? "legacy";
      const sourceId = typeof payload.sourceId === "string" ? payload.sourceId : undefined;
      const note = isRecord(payload.note) ? payload.note as unknown as NoteEvent : null;
      const base = [...analysis.notes.guitar, ...(analysis.notes.guitar_rhythm ?? [])]
        .find((item) => item.id === sourceId || (anchor?.startSec !== undefined && Math.abs(item.start_sec - anchor.startSec) < 0.02));
      const idPart = base?.id ?? (note ? `user-${operation.opId}` : sourceId ?? operation.opId);
      const key = `${vocabulary}:${rhythm ? "rhythm" : "lead"}:${idPart}${base ? `:${base.start_sec}:${base.midi}` : ""}`;
      tabEdits[key] = note;
    } else if (type === "loop.set") {
      if (payload.clear === true) {
        loop = { enabled: false, startSec: null, endSec: null };
      } else if (payload.saved === true) {
        if (typeof payload.startSec === "number" && typeof payload.endSec === "number"
            && 0 <= payload.startSec && payload.startSec < payload.endSec && payload.endSec <= analysis.meta.duration_sec) {
          savedLoops.push({ enabled: true, startSec: payload.startSec, endSec: payload.endSec });
        }
      } else if (payload.saved === false) {
        const start = Number(payload.startSec), end = Number(payload.endSec);
        const index = savedLoops.findIndex((item) => item.startSec === start && item.endSec === end);
        if (index >= 0) savedLoops.splice(index, 1);
      } else {
        const startSec = typeof payload.startSec === "number" ? payload.startSec : anchor?.startSec ?? null;
        const endSec = typeof payload.endSec === "number" ? payload.endSec : anchor?.endSec ?? null;
        if (startSec !== null && endSec !== null && 0 <= startSec && startSec < endSec && endSec <= analysis.meta.duration_sec) {
          loop = { enabled: payload.enabled === true, startSec, endSec };
        }
      }
    }
  }
  return { corrections, tabEdits, loop, savedLoops };
}
