"use client";

import { editHistoryState } from "@/lib/editOverlay";
import type { TrackEditDocument } from "@/lib/editOverlay";

const LABELS: Record<string, string> = {
  "beatGrid.set": "Beat grid correction",
  "chord.set": "Chord edit",
  "chord.repeatSet": "Repeat chord edit",
  "tab.set": "Tab edit",
  "loop.set": "Loop edit",
};

export function EditHistory({ document, busy = false, onUndo, onRedo }: {
  document: TrackEditDocument;
  busy?: boolean;
  onUndo: (groupId: string) => void;
  onRedo: (undoOpId: string) => void;
}) {
  const history = editHistoryState(document.operations);
  const groupedTypes = new Map<string, Set<string>>();
  for (const operation of document.operations) {
    if (operation.type === "history.undo" || operation.type === "history.redo") continue;
    const types = groupedTypes.get(operation.groupId) ?? new Set<string>();
    types.add(operation.type);
    groupedTypes.set(operation.groupId, types);
  }
  const labelFor = (groupId: string) => {
    const labels = [...(groupedTypes.get(groupId) ?? new Set<string>())].map((type) => LABELS[type] ?? "Edit");
    return labels.length > 1 ? `${labels.length} edits together` : labels[0] ?? "Edit";
  };

  return <section className="studio-panel space-y-3" aria-labelledby="edit-history-title">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 id="edit-history-title" className="text-xl font-semibold">Edit history</h2>
        <p className="text-sm opacity-75">Changes are saved on this device and can be undone together.</p>
      </div>
      <div className="flex gap-2">
        <button className="playalong-button" type="button" disabled={busy || !history.undoGroupId}
          onClick={() => history.undoGroupId && onUndo(history.undoGroupId)}>
          Undo last edit
        </button>
        <button className="playalong-button" type="button" disabled={busy || !history.redoUndoOpId}
          onClick={() => history.redoUndoOpId && onRedo(history.redoUndoOpId)}>
          Redo
        </button>
      </div>
    </div>
    {history.entries.length ? <ol className="space-y-2" aria-label="Saved edit history">
      {history.entries.slice(0, 12).map((entry) => <li key={entry.groupId}
        className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#45403a] px-3 py-2 text-sm">
        <span>{labelFor(entry.groupId)}{entry.operationCount > 1 ? ` · ${entry.operationCount} parts` : ""}
          <time className="ml-2 text-xs opacity-60" dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time>
        </span>
        <span className={entry.active ? "text-[#9fc79f]" : "text-[#c5aa8d]"}>
          {entry.active ? "Active" : "Undone"}
        </span>
      </li>)}
    </ol> : <p className="text-sm opacity-70">No saved edits yet.</p>}
  </section>;
}
