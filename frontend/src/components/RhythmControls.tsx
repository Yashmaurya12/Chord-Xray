"use client";

import { useEffect, useRef, useState } from "react";
import type { TrackAnalysis } from "@/types/analysis";
import { estimateTapTempo } from "@/lib/tapTempo";

export function RhythmControls({ trackId, analysis, playbackRate, metronomeEnabled,
  onToggleMetronome, onApplyTempo }: {
  trackId: string; analysis: TrackAnalysis; playbackRate: number; metronomeEnabled: boolean;
  onToggleMetronome: () => void; onApplyTempo: (bpm: number) => Promise<void>;
}) {
  const [targetTempo, setTargetTempo] = useState(analysis.meta.bpm);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const taps = useRef<number[]>([]);
  const meter = Number(analysis.meta.time_signature.split("/")[0]) === 3 ? 3 : 4;
  const tempoIsValid = Number.isFinite(targetTempo) && targetTempo >= 30 && targetTempo <= 300;

  useEffect(() => setTargetTempo(analysis.meta.bpm), [analysis.meta.bpm]);

  function tapTempo() {
    const now = performance.now();
    const previous = taps.current;
    taps.current = [...(previous.length && now - previous[previous.length - 1] > 2000 ? [] : previous), now].slice(-8);
    const estimate = estimateTapTempo(taps.current);
    if (estimate !== null) {
      setTargetTempo(estimate);
      setMessage(`Tap tempo: ${estimate.toFixed(1)} BPM. Apply it to update the beat grid.`);
    } else {
      setMessage("Keep tapping evenly; tempo appears after three taps.");
    }
  }

  async function applyTempo() {
    if (!tempoIsValid || Math.abs(targetTempo - analysis.meta.bpm) < 0.1 || trackId === "demo") return;
    setSaving(true);
    setMessage("");
    try {
      await onApplyTempo(targetTempo);
      setMessage(`Beat grid updated to about ${targetTempo.toFixed(1)} BPM. Chords and strumming were rebuilt.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The tempo override could not be applied.");
    } finally {
      setSaving(false);
    }
  }

  return <section className="studio-panel space-y-3" aria-labelledby="rhythm-controls-title">
    <div>
      <h2 id="rhythm-controls-title" className="text-xl font-semibold">Metronome and tempo</h2>
      <p className="text-sm opacity-75">The click runs on its own and follows the current practice speed.</p>
    </div>
    <div className="flex flex-wrap items-end gap-3">
      <button className="playalong-button" type="button" aria-pressed={metronomeEnabled}
        onClick={onToggleMetronome}>{metronomeEnabled ? "Stop metronome" : "Start metronome"}</button>
      <span className="text-sm">{(analysis.meta.bpm * playbackRate).toFixed(1)} BPM · {meter}/4</span>
      <button className="playalong-button" type="button" onClick={tapTempo}>Tap tempo</button>
      <label className="grid gap-1 text-sm">Tempo override (BPM)
        <input aria-label="Tempo override BPM" className="w-28 rounded border border-[#655b51] bg-[#141312] p-2"
          type="number" min="30" max="300" step="0.1" value={Number.isFinite(targetTempo) ? targetTempo : ""}
          onChange={(event) => setTargetTempo(Number(event.target.value))} />
      </label>
      <button className="playalong-button" type="button" disabled={saving || !tempoIsValid ||
        Math.abs(targetTempo - analysis.meta.bpm) < 0.1 || trackId === "demo"}
        onClick={() => void applyTempo()}>{saving ? "Rebuilding grid…" : "Apply tempo to grid"}</button>
    </div>
    {trackId === "demo" && <p className="text-sm opacity-75">Tempo-grid edits are available for uploaded tracks.</p>}
    {message && <p role="status" aria-live="polite" className="text-sm">{message}</p>}
  </section>;
}
