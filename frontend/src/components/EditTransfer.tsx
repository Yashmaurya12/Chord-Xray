"use client";

import { useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { EDIT_MAX_IMPORT_BYTES, exportTrackEdits, importTrackEdits } from "@/lib/editOverlay";
import type { EditResolution, TrackEditDocument } from "@/lib/editOverlay";

export function EditTransfer({ trackId, document, resolutions, onImported }: {
  trackId: string;
  document: TrackEditDocument | null;
  resolutions: EditResolution[];
  onImported: (document: TrackEditDocument) => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [message, setMessage] = useState("");

  function download() {
    if (!document) return;
    const blob = new Blob([exportTrackEdits(document)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = window.document.createElement("a");
    link.href = url;
    link.download = `chord-xray-edits-${trackId.slice(0, 12)}.json`;
    link.click();
    URL.revokeObjectURL(url);
    setMessage("Edit file exported.");
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > EDIT_MAX_IMPORT_BYTES) throw new Error("Import file is larger than 2 MiB.");
      const result = await importTrackEdits(await file.text(), trackId);
      onImported(result.document);
      setMessage(`Imported ${result.importedCount} operation(s). ${result.warnings.join(" ")}`.trim());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not import this edit file.");
    }
  }

  const migration = document?.migration;
  return <section className="flex flex-wrap items-center gap-2 text-sm" aria-label="Edit file and migration status">
    <button className="playalong-button" type="button" disabled={!document} onClick={download}>Export edits</button>
    <button className="playalong-button" type="button" onClick={() => inputRef.current?.click()}>Import edits</button>
    <input ref={inputRef} type="file" accept="application/json,.json" className="sr-only"
      aria-label="Choose edit JSON file" onChange={(event) => void upload(event)} />
    {migration && <span role="status" className="opacity-75">
      Legacy edits: {migration.migratedCount} migrated · {migration.notMigratedCount} need review. Original browser data kept.
    </span>}
    {document?.legacyUnapplied.length ? <details className="basis-full rounded border border-[#51483e] p-2">
      <summary className="cursor-pointer">Legacy edits needing review ({document.legacyUnapplied.length})</summary>
      <ul className="mt-2 list-inside list-disc space-y-1">
        {document.legacyUnapplied.map((item, index) => <li key={`${item.key}-${index}`}>{item.key}: {item.reason}</li>)}
      </ul>
    </details> : null}
    {resolutions.some((item) => item.status === "unresolved") && <details className="basis-full rounded border border-amber-700/60 p-2">
      <summary className="cursor-pointer">Edits needing review ({resolutions.filter((item) => item.status === "unresolved").length})</summary>
      <ul className="mt-2 list-inside list-disc space-y-1">
        {resolutions.filter((item) => item.status === "unresolved").map((item) =>
          <li key={item.opId}>{item.opId}: {item.message ?? "No matching time anchor was found."}</li>)}
      </ul>
    </details>}
    {resolutions.length > 0 && <span className="basis-full opacity-70">
      Resolution: {resolutions.filter((item) => item.status === "applied").length} applied · {resolutions.filter((item) => item.status === "applied-shifted").length} shifted · {resolutions.filter((item) => item.status === "superseded").length} superseded.
    </span>}
    {message && <p role="status" className="basis-full opacity-80">{message}</p>}
  </section>;
}
