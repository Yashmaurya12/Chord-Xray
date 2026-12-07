"use client";

import { useState } from "react";
import { describeVoicing, getChord, renderChordSVG } from "@/lib/chordDatabase";

export function ChordLibrary({ shape, selected, leftHanded = false, onSelect }: {
  shape?: string;
  selected?: string;
  leftHanded?: boolean;
  onSelect: (symbol: string, shapeCode: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const symbol = query || shape || "C";
  const voicings = getChord(symbol, filter);

  return (
    <details className="min-w-0 rounded border border-[#2E2B27] bg-[#1C1A18] p-3">
      <summary className="cursor-pointer py-2 font-semibold">Chord library</summary>
      <div className="flex flex-wrap gap-2 py-2">
        <label>
          Chord <input className="w-24 rounded bg-[#141312] p-2" value={query}
            placeholder={shape || "C"} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <select aria-label="Shape type" className="rounded bg-[#141312] p-2" value={filter}
          onChange={(event) => setFilter(event.target.value)}>
          <option value="all">All shapes</option>
          <option value="open">Open</option>
          <option value="barre">Barre</option>
        </select>
      </div>
      <div className="flex flex-wrap gap-2">
        {voicings.map((voicing) => (
          <button key={voicing.shapeCode} type="button"
            onClick={() => onSelect(voicing.name, voicing.shapeCode)}
            aria-pressed={selected === voicing.shapeCode && getChord(shape || "")[0]?.name === voicing.name}
            className="w-36 rounded border border-[#45403A] p-2 aria-pressed:border-[#D4845A]"
            aria-label={voicing.name + ", " + describeVoicing(voicing)}>
            <div dangerouslySetInnerHTML={{ __html: renderChordSVG(voicing, { accentColor: "#d9d0c5", leftHanded }) }} />
            <span className="text-xs capitalize">{describeVoicing(voicing)}</span>
          </button>
        ))}
        {voicings.length === 0 && <p className="text-sm">No matching shapes. Try C, F#m, or Bb7.</p>}
      </div>
    </details>
  );
}
