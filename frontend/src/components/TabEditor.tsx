"use client";

import { useRef, useState } from "react";
import type { NoteEvent } from "@/types/analysis";
import { formatTabRhythm, getTabRhythmPosition } from "@/lib/tabRhythm";
import { parseTabTechnique, TAB_TECHNIQUES } from "@/lib/tabTechniques";
import { nextTabNoteIndex } from "@/lib/tabKeyboard";

const OPEN_STRINGS = [64, 59, 55, 50, 45, 40];
const PITCH_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export function TabEditor({ notes, time, duration, beats = [], bars = [], meter = "4/4", onSave }: {
  notes: NoteEvent[]; time: number; duration: number; beats?: number[]; bars?: number[]; meter?: string;
  onSave: (source: NoteEvent, note: NoteEvent | null) => void;
}) {
  const [selected, setSelected] = useState<NoteEvent | null>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const [message, setMessage] = useState("");
  const noteButtons = useRef<Array<HTMLButtonElement | null>>([]);
  const nearby = notes.filter((note) => note.end_sec >= Math.max(0, time - 2) && note.start_sec <= time + 8).slice(0, 32);
  const rovingIndex = nearby.length ? Math.min(focusIndex, nearby.length - 1) : 0;

  return <details className="studio-panel">
    <summary className="cursor-pointer font-semibold">Edit guitar tab</summary>
    <button type="button" className="playalong-button mt-2" onClick={() => {
      const start = Math.min(Math.max(0, time), Math.max(0, duration - .25));
      setSelected({ id: "user-" + crypto.randomUUID(), midi: 64, start_sec: start,
        end_sec: Math.min(duration, start + .25), string: 1, fret: 0, pitch_name: "E4", velocity: .75 });
      setMessage("");
    }}>Add note at playhead</button>
    <p className="my-2 text-sm text-[#c7bfb5]">Near the playhead · standard tuning, before transposition and capo.</p>
    {nearby.length ? <ul className="flex flex-wrap gap-2" aria-label="Nearby guitar notes">
      {nearby.map((note, index) => <li key={note.id}><button ref={(element) => { noteButtons.current[index] = element; }}
        type="button" className="playalong-button" data-tab-note-index={index} tabIndex={index === rovingIndex ? 0 : -1}
        aria-pressed={selected?.id === note.id}
        onKeyDown={(event) => {
          const next = nextTabNoteIndex(index, event.key, nearby.length);
          if (next === null) return;
          event.preventDefault();
          setFocusIndex(next);
          requestAnimationFrame(() => noteButtons.current[next]?.focus());
        }} onClick={() => {
        setFocusIndex(index);
        setSelected(note);
        setMessage("");
      }}>
        <span>{note.start_sec.toFixed(2)}s · {note.pitch_name} · {note.string}/{note.fret}</span>
        <span className="block text-xs text-[#c7bfb5]" aria-label={`Rhythm: ${formatTabRhythm(getTabRhythmPosition(note.start_sec, note.end_sec, beats, bars, meter))}`}>
          {formatTabRhythm(getTabRhythmPosition(note.start_sec, note.end_sec, beats, bars, meter))}
        </span>
        {note.confidence != null && <> · {Math.round(note.confidence * 100)}%</>}
        {note.technique && <> · {note.technique}</>}
      </button></li>)}
    </ul> : <p className="text-sm">No nearby notes.</p>}
    {selected && <form key={selected.id} className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const start_sec = Number(data.get("start"));
      const end_sec = Number(data.get("end"));
      const string = Number(data.get("string"));
      const fret = Number(data.get("fret"));
      const technique = parseTabTechnique(data.get("technique"));
      if (!(start_sec >= 0 && end_sec > start_sec && end_sec <= duration) ||
        !Number.isInteger(string) || string < 1 || string > 6 || !Number.isInteger(fret) || fret < 0 || fret > 24 ||
        technique === undefined) {
        setMessage("Check the note timing, string, fret, and technique.");
        return;
      }
      const midi = OPEN_STRINGS[string - 1] + fret;
      onSave(selected, { ...selected, start_sec, end_sec, midi, string, fret,
        pitch_name: PITCH_NAMES[midi % 12] + (Math.floor(midi / 12) - 1), confidence: null, technique });
      setSelected(null);
      setMessage("Note updated.");
    }}>
      {[["start", "Start (s)", selected.start_sec, 0, duration, "any"],
        ["end", "End (s)", selected.end_sec, 0, duration, "any"],
        ["string", "String", selected.string, 1, 6, 1],
        ["fret", "Fret", selected.fret, 0, 24, 1]].map(([name, label, value, min, max, step]) =>
        <label key={name} className="flex flex-col gap-1 text-sm">{label}
          <input className="w-24 rounded border border-[#655b51] bg-[#141312] p-2" type="number"
            name={String(name)} defaultValue={value} min={min} max={max} step={step} required autoFocus={name === "start"} />
        </label>)}
      <label className="flex flex-col gap-1 text-sm">Technique
        <select name="technique" defaultValue={selected.technique ?? ""}
          className="min-h-11 rounded border border-[#655b51] bg-[#141312] px-2">
          <option value="">None</option>
          {TAB_TECHNIQUES.map((technique) => <option key={technique} value={technique}>
            {technique === "hammer-on" ? "Hammer-on" : technique === "pull-off" ? "Pull-off" : technique[0].toUpperCase() + technique.slice(1)}
          </option>)}
        </select>
      </label>
      <button className="playalong-button" type="submit">Save note</button>
      {notes.some((note) => note.id === selected.id) && <button className="playalong-button" type="button" onClick={() => {
        onSave(selected, null);
        setSelected(null);
        setMessage("Note removed.");
      }}>Remove note</button>}
      <button className="playalong-button" type="button" onClick={() => setSelected(null)}>Cancel</button>
    </form>}
    {message && <p className="mt-2 text-sm" role="status">{message}</p>}
  </details>;
}
