"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, HardDrive, RefreshCw, Trash2 } from "lucide-react";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
type Track = { track_id: string; title: string; size_bytes: number; updated_at: number; active: boolean };
type Storage = { tracks: Track[]; total_bytes: number; max_gb: number; max_age_days: number };
const formatSize = (value: number) => value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(2)} GB`
  : value >= 1024 ** 2 ? `${(value / 1024 ** 2).toFixed(1)} MB` : `${(value / 1024).toFixed(0)} KB`;

export default function StorageSettingsPage() {
  const [storage, setStorage] = useState<Storage | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const response = await fetch(`${API_URL}/api/storage`, { cache: "no-store" });
      if (!response.ok) throw new Error("The storage service could not be reached.");
      setStorage(await response.json()); setError("");
    } catch (err) { setError(err instanceof Error ? err.message : "Could not load storage."); }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  async function cleanOldTracks() {
    if (!window.confirm("Remove completed track caches beyond the configured age or size limits?")) return;
    setBusy(true);
    try {
      const response = await fetch(`${API_URL}/api/storage/cleanup`, { method: "POST" });
      if (!response.ok) throw new Error("Storage cleanup failed.");
      setStorage(await response.json()); setError("");
    } catch (err) { setError(err instanceof Error ? err.message : "Storage cleanup failed."); }
    finally { setBusy(false); }
  }

  async function removeTrack(track: Track) {
    if (!window.confirm(`Delete the cached audio, stems, and analysis for “${track.title}”?`)) return;
    setBusy(true);
    try {
      const response = await fetch(`${API_URL}/api/storage/tracks/${track.track_id}`, { method: "DELETE" });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.detail || "Could not delete this track.");
      }
      await refresh();
    } catch (err) { setError(err instanceof Error ? err.message : "Could not delete this track."); }
    finally { setBusy(false); }
  }

  return <main className="min-h-screen bg-[#141312] px-4 py-8 text-[#EAE5DC] sm:px-8">
    <div className="mx-auto max-w-3xl space-y-6">
      <Link href="/setup" className="inline-flex items-center gap-2 text-sm text-[#c7bfb5] hover:text-white"><ArrowLeft className="h-4 w-4" /> Setup status</Link>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div><p className="text-xs uppercase tracking-[.2em] text-[#D4845A]">Settings</p><h1 className="mt-1 text-3xl font-semibold">Storage</h1>
          <p className="mt-2 text-sm text-[#c7bfb5]">Manage saved audio, stems, and analyses on this installation.</p></div>
        <button onClick={() => void refresh()} disabled={busy} className="inline-flex min-h-10 items-center gap-2 rounded border border-[#51483e] px-3 text-sm disabled:opacity-50"><RefreshCw className="h-4 w-4" /> Refresh</button>
      </header>
      {error && <p role="alert" className="rounded border border-[#875c4e] bg-[#261a16] p-3 text-sm">{error}</p>}
      {storage && <>
        <section className="flex flex-wrap items-center justify-between gap-3 rounded border border-[#39342f] bg-[#1C1A18] p-4">
          <div className="flex items-center gap-3"><HardDrive className="h-6 w-6 text-[#D4845A]" /><div>
            <p className="font-medium">{formatSize(storage.total_bytes)} used by {storage.tracks.length} track{storage.tracks.length === 1 ? "" : "s"}</p>
            <p className="mt-1 text-sm text-[#c7bfb5]">Automatic limits: {storage.max_gb} GB and {storage.max_age_days} days.</p>
          </div></div>
          <button onClick={() => void cleanOldTracks()} disabled={busy} className="min-h-10 rounded bg-[#D4845A] px-4 text-sm font-semibold text-[#141312] disabled:opacity-50">Clean up old tracks</button>
        </section>
        <section className="space-y-2">
          {storage.tracks.map((track) => <article key={track.track_id} className="flex flex-wrap items-center justify-between gap-3 rounded border border-[#39342f] bg-[#1C1A18] p-4">
            <div className="min-w-0"><h2 className="truncate font-medium">{track.title}</h2>
              <p className="mt-1 text-sm text-[#c7bfb5]">{formatSize(track.size_bytes)} · updated {new Date(track.updated_at * 1000).toLocaleDateString()}{track.active ? " · analysis running" : ""}</p></div>
            <button onClick={() => void removeTrack(track)} disabled={busy || track.active} aria-label={`Delete ${track.title}`}
              className="inline-flex min-h-10 items-center gap-2 rounded border border-[#655b51] px-3 text-sm disabled:opacity-40"><Trash2 className="h-4 w-4" /> Delete</button>
          </article>)}
          {!storage.tracks.length && <p className="rounded border border-[#39342f] p-5 text-sm text-[#c7bfb5]">No analyzed tracks are stored yet.</p>}
        </section>
      </>}
    </div>
  </main>;
}
