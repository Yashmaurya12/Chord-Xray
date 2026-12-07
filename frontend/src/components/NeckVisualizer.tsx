"use client";

import { ChevronDown, ChevronLeft, ChevronRight, Pencil } from "lucide-react";
import { useState } from "react";
import { describeVoicing, getChord, renderChordSVG } from "@/lib/chordDatabase";
import type { ChordEvent, InstrumentMode, NoteEvent } from "@/types/analysis";

export function NeckVisualizer({ instrument, activeChord, activeNotes, capo, leftHanded = false, onVoicing, onEdit }: {
  instrument: InstrumentMode;
  activeChord: ChordEvent | null;
  activeNotes: NoteEvent[];
  capo: number;
  leftHanded?: boolean;
  onVoicing: (symbol: string, shape: string) => void;
  onEdit?: () => void;
}) {
  const [fretboardOpen, setFretboardOpen] = useState(true);
  const guitar = instrument === "guitar";
  const labels = guitar ? ["e", "B", "G", "D", "A", "E"] : ["G", "D", "A", "E"];
  const offset = guitar ? capo : 0;
  const shapes = activeChord ? getChord(activeChord.symbol) : [];
  const shapeIndex = shapes.findIndex((shape) =>
    shape.frets.every((fret, index) => fret === activeChord?.fingering_frets[index]));
  const shape = shapes[shapeIndex];
  const voicing = guitar && activeChord?.symbol !== "N.C."
    ? activeChord?.fingering_frets : undefined;
  const notes = new Map(activeNotes.map((note) => [note.string, note.fret]));
  const physicalFrets = [...(voicing ?? []), ...notes.values()].filter((fret) => fret >= 0)
    .map((fret) => fret + offset);
  const min = Math.min(...physicalFrets);
  const max = Math.max(...physicalFrets);
  const first = physicalFrets.length && max >= offset + 8 ? Math.max(offset, min - 1) : offset;
  const last = Math.max(first + 7, Number.isFinite(max) ? max : 0);
  const frets = Array.from({ length: last - first + 1 }, (_, index) => first + index);

  function cycle(direction: number) {
    const next = shapes[(shapeIndex + direction + shapes.length) % shapes.length];
    onVoicing(next.name, next.shapeCode);
  }

  return (
    <section className="studio-neck-layout">
      <div className="studio-panel">
        <header className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Current chord</h2>
          {onEdit && <button type="button" title="Edit chord and timing" aria-label="Edit chord and timing"
            onClick={onEdit}><Pencil size={16} /></button>}
        </header>
        {shape ? (
          <>
            <div className="mx-auto w-full max-w-64" dangerouslySetInnerHTML={{
              __html: renderChordSVG(shape, { accentColor: "#d9d0c5", leftHanded }),
            }} />
            <p className="text-center text-sm">{describeVoicing(shape)}{offset ? " relative to capo" : ""}</p>
            {shapes.length > 1 && <div className="mt-2 flex items-center justify-center gap-2">
              <button type="button" title="Previous voicing" aria-label="Previous voicing" onClick={() => cycle(-1)}><ChevronLeft size={16} /></button>
              <span className="text-sm">{shapeIndex + 1} / {shapes.length}</span>
              <button type="button" title="Next voicing" aria-label="Next voicing" onClick={() => cycle(1)}><ChevronRight size={16} /></button>
            </div>}
          </>
        ) : <p className="mt-2 text-sm">{activeChord?.symbol ?? "Select a chord"}</p>}
      </div>
      <div className="studio-panel min-w-0">
        <header className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Live fretboard</h2>
          <button type="button" className="playalong-button" aria-expanded={fretboardOpen}
            aria-controls="live-fretboard-content" onClick={() => setFretboardOpen((open) => !open)}>
            {fretboardOpen ? "Collapse" : "Expand"}<ChevronDown size={16} aria-hidden="true" />
          </button>
        </header>
        {fretboardOpen && <div id="live-fretboard-content">
        <p className="mb-2 text-sm text-[#c7bfb5]">
          {offset ? "Physical fret numbers · Capo " + offset : "Physical fret numbers"}
        </p>
        <div className="studio-fretboard-wrap" style={{ resize: "vertical" }} role="img"
          aria-label={`${guitar ? "Guitar" : "Bass"} fretboard with current chord shape and live notes`}>
          <svg className="studio-fretboard" viewBox="0 0 760 230" preserveAspectRatio="xMinYMin meet">
            <rect x="46" y="30" width="690" height="166" rx="5" fill="#27231f" stroke="#b7aea3" strokeWidth="2" />
            {frets.map((fret, index) => {
              const x = 46 + (index / Math.max(1, frets.length - 1)) * 690;
              return <g key={fret}>
                <line x1={x} y1="30" x2={x} y2="196" stroke={index === 0 ? "#e5ddd2" : "#766f66"}
                  strokeWidth={index === 0 ? 5 : 2} />
                <text x={x} y="22" textAnchor="middle" fill="#eee8df" fontSize="14">{fret}</text>
              </g>;
            })}
            {labels.map((label, row) => {
              const y = 38 + row * (150 / Math.max(1, labels.length - 1));
              const relative = voicing?.[5 - row];
              const physicalChordFret = relative !== undefined && relative >= 0 ? relative + offset : -1;
              const played = notes.get(row + 1);
              const physicalNoteFret = played === undefined ? -1 : played + offset;
              const xFor = (fret: number) => fret <= first ? 52
                : 46 + ((fret - first - .5) / Math.max(1, frets.length - 1)) * 690;
              const chordX = physicalChordFret >= 0 ? xFor(physicalChordFret) : -1;
              const noteX = physicalNoteFret >= 0 ? xFor(physicalNoteFret) : -1;
              return <g key={label}>
                <text x="25" y={y + 5} textAnchor="middle" fill="#f3ede4" fontSize="15" fontWeight="700">{label}</text>
                <line x1="46" y1={y} x2="736" y2={y} stroke="#d4ccc1" strokeWidth={1.3 + (labels.length - row) * .18} />
                {chordX >= 0 && <g>
                  <circle cx={chordX} cy={y} r="12" fill="#d4845a" stroke="#fff3e8" strokeWidth="1.5" />
                  {shape?.fingers[5 - row] > 0 && <text x={chordX} y={y + 4} textAnchor="middle" fill="#201712" fontSize="11" fontWeight="800">
                    {shape.fingers[5 - row]}
                  </text>}
                </g>}
                {noteX >= 0 && <g>
                  <circle cx={noteX} cy={y} r="10" fill="#8ebd94" stroke="#f2fff3" strokeWidth="1.5" />
                  <text x={noteX} y={y + 4} textAnchor="middle" fill="#101a11" fontSize="10" fontWeight="800">{physicalNoteFret}</text>
                </g>}
              </g>;
            })}
          </svg>
          <div className="flex flex-wrap gap-4 text-sm" aria-hidden="true">
            <span><i className="neck-legend-dot" data-kind="chord" /> Chord shape{shape ? ` · ${shape.name}` : ""}</span>
            <span><i className="neck-legend-dot" data-kind="note" /> Live note</span>
          </div>
        </div>
        </div>}
      </div>
    </section>
  );
}
