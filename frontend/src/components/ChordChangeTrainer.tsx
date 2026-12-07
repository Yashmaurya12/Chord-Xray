"use client";

import { useMemo } from "react";
import type { ChordEvent } from "@/types/analysis";
import { getChord, renderChordSVG, transposeChord } from "@/lib/chordDatabase";
import { findHardChordChanges } from "@/lib/chordTrainer";

export function ChordChangeTrainer({ chords, bpm, meter, duration, capo, leftHanded = false, metronomeEnabled,
  onLoop, onToggleMetronome }: {
  chords: ChordEvent[]; bpm: number; meter: string; duration: number; capo: number;
  leftHanded?: boolean;
  metronomeEnabled: boolean; onLoop: (startSec: number, endSec: number) => void; onToggleMetronome: () => void;
}) {
  const changes = useMemo(() => findHardChordChanges(chords, bpm, meter, duration, capo),
    [chords, bpm, meter, duration, capo]);

  function drill(startSec: number, endSec: number) {
    onLoop(startSec, endSec);
    if (!metronomeEnabled) onToggleMetronome();
  }

  return <details className="studio-panel space-y-3">
    <summary className="cursor-pointer text-lg font-semibold">Chord-change trainer</summary>
    <p className="text-sm text-[#c7bfb5]">Hardest capo-relative shape changes are listed first. Each drill loops one bar before and after the change with the metronome on.</p>
    {changes.length ? <div className="grid gap-3 sm:grid-cols-2">
      {changes.map((change) => {
        const fromShape = getChord(transposeChord(change.from, -capo) ?? change.from)[0];
        const toShape = getChord(transposeChord(change.to, -capo) ?? change.to)[0];
        return <article key={`${change.from}-${change.to}`} className="rounded-lg border border-[#51483e] bg-[#171513] p-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold">{change.from} → {change.to}</h3>
            <span className="studio-repeat">Shape shift {change.shapeDistance.toFixed(1)} · {change.occurrences}×</span>
          </div>
          <div className="my-2 grid grid-cols-2 gap-3">
            {[fromShape, toShape].map((shape, index) => <div key={index} className="text-center">
              {shape && <div className="mx-auto w-24" dangerouslySetInnerHTML={{
                __html: renderChordSVG(shape, { accentColor: "#d9d0c5", leftHanded }),
              }} />}
              <span className="text-xs">{index ? "Next shape" : "Starting shape"}</span>
            </div>)}
          </div>
          <button className="playalong-button" type="button" onClick={() => drill(change.startSec, change.endSec)}>
            Loop this change
          </button>
        </article>;
      })}
    </div> : <p className="text-sm text-[#c7bfb5]">Not enough playable chord changes were found for a drill.</p>}
  </details>;
}
