"use client";

import { ChevronLeft, ChevronRight, Pencil } from "lucide-react";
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
            <div className="mx-auto w-full max-w-48" dangerouslySetInnerHTML={{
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
        <h2 className="text-lg font-semibold">Live neck</h2>
        <p className="mb-2 text-sm text-[#c7bfb5]">
          {offset ? "Physical fret numbers · Capo " + offset : "Physical fret numbers"}
        </p>
        <div className="overflow-x-auto">
          <table className="studio-neck-table">
            <thead><tr><th scope="col">String</th>{frets.map((fret) => <th scope="col" key={fret}>{fret}</th>)}
              {voicing && <th scope="col">Shape</th>}</tr></thead>
            <tbody>{labels.map((label, row) => {
              const relative = voicing?.[5 - row];
              const played = notes.get(row + 1);
              return <tr key={label}><th scope="row">{label}</th>
                {frets.map((fret) => {
                  const chordDot = relative !== undefined && relative >= 0 && relative + offset === fret;
                  const noteDot = played !== undefined && played + offset === fret;
                  return <td key={fret}>{(chordDot || noteDot) && (
                    <span className="studio-neck-dot" data-playing={noteDot}
                      aria-label={(chordDot ? "Chord fret " : "Playing fret ") + fret}>{fret}</span>
                  )}</td>;
                })}
                {voicing && <td>{relative === undefined || relative < 0 ? "×" : relative + offset}</td>}
              </tr>;
            })}</tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
