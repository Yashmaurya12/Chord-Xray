"use client";

import { useMemo, useState } from "react";
import type { TrackAnalysis } from "@/types/analysis";
import { appendEditGroup } from "@/lib/editOverlay";
import type { EditResolution } from "@/lib/editOverlay";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

function defaultBeatOne(analysis: TrackAnalysis) {
  const firstBar = analysis.bar_boundaries?.find((time) => time > 0 && time < analysis.meta.duration_sec);
  if (firstBar === undefined || !analysis.beats.length) return 0;
  return analysis.beats.reduce((best, beat, index) =>
    Math.abs(beat - firstBar) < Math.abs(analysis.beats[best] - firstBar) ? index : best, 0);
}

export function BeatGridEditor({ trackId, analysis, onSaved }: {
  trackId: string;
  analysis: TrackAnalysis;
  onSaved: (analysis: TrackAnalysis, resolutions: Array<{ opId: string; groupId: string; status: string; message?: string | null }>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [beats, setBeats] = useState(analysis.beats);
  const [meter, setMeter] = useState(Number(analysis.meta.time_signature.split("/")[0]) === 3 ? 3 : 4);
  const [beatOne, setBeatOne] = useState(() => defaultBeatOne(analysis));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const barIndexes = useMemo(() => beats.flatMap((_, index) =>
    (index - beatOne + beats.length * meter) % meter === 0 ? [index] : []), [beats, beatOne, meter]);

  function moveBeat(index: number, clientX: number, element: HTMLElement) {
    const bounds = element.getBoundingClientRect();
    if (!bounds.width) return;
    const previous = beats[index - 1] ?? 0;
    const next = beats[index + 1] ?? analysis.meta.duration_sec;
    const time = Math.max(previous + .2, Math.min(next - .2,
      ((clientX - bounds.left) / bounds.width) * analysis.meta.duration_sec));
    setBeats((current) => current.map((beat, i) => i === index ? Number(time.toFixed(3)) : beat));
  }

  async function save() {
    setSaving(true);
    setMessage("");
    try {
      const anchorDeltas = analysis.beats.flatMap((timeSec, index) => {
        const deltaSec = beats[index] - timeSec;
        return Number.isFinite(deltaSec) && Math.abs(deltaSec) > 0.001 ? [{ timeSec, deltaSec }] : [];
      });
      const document = await appendEditGroup(trackId, [{
        type: "beatGrid.set", anchor: { startSec: beats[beatOne], toleranceBeats: 0.5 },
        payload: { meter, beatOneTimeSec: beats[beatOne], anchorDeltas },
      }]);
      const response = await fetch(`${API_URL}/api/tracks/${trackId}/derive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ schemaVersion: 1, audioHash: trackId,
          revision: document.revision, operations: document.operations }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.detail || "Could not update the beat grid.");
      }
      const derived = await response.json() as { analysis: TrackAnalysis; resolutions: EditResolution[] };
      const updated = derived.analysis;
      onSaved(updated, derived.resolutions);
      setBeats(updated.beats);
      setMeter(Number(updated.meta.time_signature.split("/")[0]) === 3 ? 3 : 4);
      setBeatOne(defaultBeatOne(updated));
      const unresolved = derived.resolutions.filter((item) => item.status === "unresolved");
      setMessage(unresolved.length
        ? `Grid edit saved. ${unresolved.length} edit(s) need review; the original analysis was kept.`
        : "Grid saved. Chords, sections, and strumming were recalculated from the cached stems.");
      setOpen(false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not update the beat grid.");
    } finally {
      setSaving(false);
    }
  }

  return <section className="studio-panel space-y-3" aria-labelledby="beat-grid-title">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 id="beat-grid-title" className="text-xl font-semibold">Beat grid</h2>
        <p className="text-sm opacity-75">Correct the bar lines, then rebuild a saved practice view. The original analysis stays unchanged.</p>
      </div>
      <button className="playalong-button" type="button" aria-expanded={open}
        onClick={() => {
          if (!open) {
            setBeats(analysis.beats);
            setMeter(Number(analysis.meta.time_signature.split("/")[0]) === 3 ? 3 : 4);
            setBeatOne(defaultBeatOne(analysis));
          }
          setOpen(!open); setMessage("");
        }}>
        {open ? "Close editor" : "Edit beat grid"}
      </button>
    </div>
    {open && <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <label>Meter <select value={meter} onChange={(event) => setMeter(Number(event.target.value))}
          className="rounded border border-[#655b51] bg-[#141312] p-2">
          <option value={4}>4/4</option><option value={3}>3/4</option>
        </select></label>
        <p className="text-sm opacity-75">Drag a strong line to move its beat. Select one, then set it as beat 1.</p>
        <button className="playalong-button" type="button" disabled={!beats.length}
          onClick={() => { setBeatOne(Math.min(...barIndexes, beats.length - 1)); setMessage(""); }}>
          Set selected line as beat 1
        </button>
      </div>
      <div className="relative h-16 touch-none rounded-lg border border-[#51483e] bg-[#171513]"
        role="group" aria-label="Song beat timeline">
        <div className="absolute inset-x-0 top-1/2 h-px bg-[#51483e]" />
        {beats.map((beat, index) => {
          const isBar = barIndexes.includes(index);
          return <button key={index} type="button" aria-label={`${isBar ? "Bar line" : "Beat"} at ${beat.toFixed(2)} seconds${index === beatOne ? ", beat 1" : ""}`}
            title={`${beat.toFixed(2)}s${index === beatOne ? " · beat 1" : ""}`}
            className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full ${isBar ? "h-10 w-2" : "h-3 w-1"} ${index === beatOne ? "bg-amber-300" : isBar ? "bg-[#e6d9c5]" : "bg-[#73695f]"}`}
            style={{ left: `${Math.max(0, Math.min(100, beat / analysis.meta.duration_sec * 100))}%` }}
            onClick={() => { if (isBar) setBeatOne(index); }}
            onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); if (isBar) setBeatOne(index); }}
            onPointerMove={(event) => { if (event.buttons === 1 && isBar) moveBeat(index, event.clientX, event.currentTarget.parentElement!); }}
            onKeyDown={(event) => {
              if (!isBar || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
              event.preventDefault();
              const delta = event.key === "ArrowLeft" ? -.02 : .02;
              const previous = beats[index - 1] ?? 0;
              const next = beats[index + 1] ?? analysis.meta.duration_sec;
              const time = Math.max(previous + .2, Math.min(next - .2, beat + delta));
              setBeats((current) => current.map((value, i) => i === index ? Number(time.toFixed(3)) : value));
            }} />;
        })}
      </div>
      <p className="text-xs opacity-70">Amber marks the chosen beat 1. Keyboard users can focus a bar line and nudge it with the arrow keys.</p>
      <button className="playalong-button" type="button" disabled={saving || beats.length < meter * 2}
        onClick={() => void save()}>{saving ? "Rebuilding from cached stems…" : "Save grid and rebuild"}</button>
    </div>}
    {message && <p role="status" className="text-sm">{message}</p>}
  </section>;
}
