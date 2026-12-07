"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Music2, Pencil, Play, Printer, Square } from "lucide-react";
import type { ChordEvent } from "@/types/analysis";
import { getChord, renderChordSVG } from "@/lib/chordDatabase";
import { lookupLyrics } from "@/lib/lyricsLookup";
import { simplifyChord } from "./ChordProgression";
import { renderChordPro } from "@/lib/chordProExport";
import { buildLeadSheetLines, groupLeadSheetChords } from "@/lib/leadSheet";
import { createMidiFile } from "@/lib/midiExport";
import { renderMusicXML } from "@/lib/musicXmlExport";
import type { NoteEvent } from "@/types/analysis";

const stamp = "(\\d{1,3}):([0-5]\\d(?:[.:]\\d{1,3})?)";

function seconds(minutes: string, value: string) {
  return Number(minutes) * 60 + Number(value.replace(":", "."));
}

export function parseLyrics(source: string) {
  const lines: { time: number; text: string; section: string; words: { time: number; text: string }[] }[] = [];
  const offset = Number(source.match(/^\[offset:\s*([+-]?\d+)\]/im)?.[1] ?? 0) / 1000;
  let section = "";
  for (const row of source.split(/\r?\n/)) {
    const tags = [...row.matchAll(new RegExp("\\[" + stamp + "\\]", "g"))];
    if (!tags.length) {
      const heading = row.trim().match(/^\[([^\]:]+)\]$/);
      if (heading) section = heading[1];
      continue;
    }
    const content = row.slice((tags.at(-1)?.index ?? 0) + tags.at(-1)![0].length).trim();
    const text = content.replace(new RegExp("<" + stamp + ">", "g"), "").trim();
    for (const tag of tags) {
      const time = Math.max(0, seconds(tag[1], tag[2]) + offset);
      const anchors = [...content.matchAll(new RegExp("<" + stamp + ">", "g"))];
      const words = anchors.map((anchor, index) => ({
        time: Math.max(time, seconds(anchor[1], anchor[2]) + offset),
        text: content.slice(anchor.index! + anchor[0].length, anchors[index + 1]?.index),
      })).filter((word) => word.text.trim());
      const prefix = content.slice(0, anchors[0]?.index ?? 0);
      if (prefix.trim()) words.unshift({ time, text: prefix });
      lines.push({ time, text, section, words: tags.length === 1 ? words : [] });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

function collapseAdjacentChordRepeats(chords: ChordEvent[]) {
  return chords.filter((chord, index) => index === 0 || chords[index - 1].symbol !== chord.symbol);
}

type Stroke = "D" | "U" | "-";
const DEFAULT_PATTERN: Stroke[] = ["D", "-", "D", "U", "-", "U", "D", "U"];
const strokeLabels = { D: "Downstroke", U: "Upstroke", "-": "Rest" } as const;

function StrummingPattern({ pattern, onChange, bpm, chord, capo }: {
  pattern: Stroke[]; onChange: (pattern: Stroke[]) => void; bpm: number; chord?: ChordEvent; capo: number;
}) {
  const [step, setStep] = useState(-1);
  const [error, setError] = useState("");
  const timers = useRef<number[]>([]);
  const context = useRef<AudioContext | null>(null);

  function stop() {
    timers.current.forEach(window.clearTimeout);
    timers.current = [];
    const audio = context.current;
    context.current = null;
    if (audio && audio.state !== "closed") void audio.close();
  }

  useEffect(() => () => {
    timers.current.forEach(window.clearTimeout);
    if (context.current && context.current.state !== "closed") void context.current.close();
    context.current = null;
  }, []);

  async function preview() {
    if (context.current) { stop(); setStep(-1); return; }
    setError("");
    const candidate = chord?.fingering_frets ?? [-1, 3, 2, 0, 1, 0];
    const frets = candidate.some((fret) => fret >= 0) ? candidate : [-1, 3, 2, 0, 1, 0];
    const pitches = frets.flatMap((fret, index) => fret < 0 ? [] : [fret + capo + [40, 45, 50, 55, 59, 64][index]]);
    try {
      const audio = new AudioContext();
      context.current = audio;
      await audio.resume();
      if (context.current !== audio) return;
      setStep(0);
      const interval = 30 / bpm;
      const start = audio.currentTime + 0.05;
      pattern.forEach((stroke, index) => {
        timers.current.push(window.setTimeout(() => setStep(index), (0.05 + index * interval) * 1000));
        if (stroke === "-") return;
        const notes = stroke === "D" ? pitches : [...pitches].reverse();
        notes.forEach((note, string) => {
          const time = start + index * interval + string * 0.012;
          const oscillator = audio.createOscillator();
          const envelope = audio.createGain();
          oscillator.type = "triangle";
          oscillator.frequency.value = 440 * 2 ** ((note - 69) / 12);
          envelope.gain.setValueAtTime(0.001, time);
          envelope.gain.exponentialRampToValueAtTime(0.035, time + 0.008);
          envelope.gain.exponentialRampToValueAtTime(0.001, time + 0.18);
          oscillator.connect(envelope).connect(audio.destination);
          oscillator.start(time);
          oscillator.stop(time + 0.19);
        });
      });
      timers.current.push(window.setTimeout(() => { stop(); setStep(-1); },
        (0.05 + pattern.length * interval + 0.2) * 1000));
    } catch {
      stop();
      setStep(-1);
      setError("Audio preview is unavailable.");
    }
  }

  return <section className="studio-panel" aria-labelledby="strumming-title">
    <div className="flex items-center justify-between gap-2">
      <h3 id="strumming-title" className="font-semibold">Strumming pattern</h3>
      <button type="button" className="playalong-button" onClick={() => void preview()}
        title={step < 0 ? "Preview pattern" : "Stop preview"} aria-label={step < 0 ? "Preview pattern" : "Stop preview"}>
        {step < 0 ? <Play size={16} /> : <Square size={16} />}
      </button>
    </div>
    <p className="my-2 text-sm text-[#c7bfb5]">Suggested practice pattern · {Math.round(bpm)} BPM</p>
    <div className="grid grid-cols-8 gap-1" aria-label="Editable eighth-note pattern">
      {pattern.map((stroke, index) => <button type="button" key={index} disabled={step >= 0}
        className="playalong-stroke" data-active={step === index}
        aria-label={(index % 2 ? "And of beat " : "Beat ") + (Math.floor(index / 2) + 1) + ", " + strokeLabels[stroke] + ". Change stroke"}
        onClick={() => onChange(pattern.map((value, position) => position === index
          ? ({ D: "U", U: "-", "-": "D" } as const)[stroke] : value))}>
        <strong>{({ D: "↓", U: "↑", "-": "·" })[stroke]}</strong>
        <span>{index % 2 ? "&" : Math.floor(index / 2) + 1}</span>
      </button>)}
    </div>
    <p className="mt-2 text-xs text-[#c7bfb5]">Select a beat to cycle down, up, or rest.</p>
    {error && <p role="status">{error}</p>}
  </section>;
}

export function PlayAlong({ trackId, title, duration, chords, midiChords = chords, midiNotes = [], barBoundaries = [], activeIndex, time, playing, bpm, midiBpm = bpm, meter = "4/4", capo, simplify, leftHanded = false, onSeek, grid, practice, onViewChange, workspaceMode }: {
  trackId: string; title: string; duration: number; chords: ChordEvent[]; activeIndex: number; time: number; playing: boolean;
  midiChords?: ChordEvent[]; midiNotes?: NoteEvent[]; barBoundaries?: number[];
  bpm: number; midiBpm?: number; meter?: string; capo: number; simplify: boolean; leftHanded?: boolean; onSeek: (seconds: number) => void; grid: React.ReactNode; practice: React.ReactNode; onViewChange: () => void;
  workspaceMode?: "lyrics" | "grid" | "practice";
}) {
  const [lyrics, setLyrics] = useState("");
  const [view, setView] = useState<"lyrics" | "grid" | "practice" | null>(null);
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof lookupLyrics>>>(null);
  const [lookupStatus, setLookupStatus] = useState<"loading" | "missing" | "unavailable" | "ready">("loading");
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [pattern, setPattern] = useState<Stroke[]>(DEFAULT_PATTERN);
  const activeLine = useRef<HTMLDivElement>(null);
  const storageKey = "chord-xray:play-along:" + trackId;
  const lyricSource = lyrics || catalog?.syncedLyrics || "";
  const lines = useMemo(() => parseLyrics(lyricSource), [lyricSource]);
  const leadSheetLines = useMemo(() => buildLeadSheetLines(lines, chords), [lines, chords]);
  const chordRows = useMemo(() => groupLeadSheetChords(chords), [chords]);
  const plainLyrics = !lyrics && !lines.length ? catalog?.plainLyrics : null;
  const selectedView = workspaceMode ?? view ?? "practice";
  const currentLine = lines.findLastIndex((line) => line.time <= time);
  const section = lines[currentLine]?.section ?? lines[0]?.section;
  let first = Math.max(0, currentLine);
  while (first > 0 && section && lines[first - 1].section === section) first--;
  let last = Math.max(0, currentLine);
  while (last < lines.length - 1 && section && lines[last + 1].section === section) last++;
  const phraseStart = Math.floor(Math.max(0, activeIndex) / 8) * 8;
  const start = section ? lines[first]?.time ?? 0 : chords[phraseStart]?.start_sec ?? 0;
  const end = section ? lines[last + 1]?.time ?? Infinity : chords[phraseStart + 8]?.start_sec ?? Infinity;
  const entriesByLine = useMemo(() => {
    let chordIndex = 0;
    return lines.map((line, index) => {
      const next = lines[index + 1]?.time ?? Infinity;
      while (chordIndex < chords.length && chords[chordIndex].end_sec <= line.time) chordIndex++;
      const entries: ChordEvent[] = [];
      for (let i = chordIndex; i < chords.length && chords[i].start_sec < next; i++) {
        if (chords[i].symbol !== "N.C.") entries.push(chords[i]);
      }
      return collapseAdjacentChordRepeats(entries);
    });
  }, [chords, lines]);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
      const text = typeof saved.lyrics === "string" ? saved.lyrics : "";
      setLyrics(text);
      if (Array.isArray(saved.pattern) && saved.pattern.length === 8 &&
        saved.pattern.every((stroke: unknown) => stroke === "D" || stroke === "U" || stroke === "-")) setPattern(saved.pattern);
      else setPattern(DEFAULT_PATTERN);
    } catch { setStorageError(true); }
  }, [storageKey]);

  useEffect(() => {
    if (trackId === "demo" || !title || !Number.isFinite(duration) || duration <= 0 || lyrics.trim()) return;
    const controller = new AbortController();
    setLookupStatus("loading");
    void lookupLyrics(title, duration, controller.signal).then((match) => {
      if (controller.signal.aborted) return;
      setCatalog(match);
      setLookupStatus(match ? "ready" : "missing");
    }).catch(() => {
      if (!controller.signal.aborted) setLookupStatus("unavailable");
    });
    return () => controller.abort();
  }, [trackId, title, duration, lyrics, attempt]);

  useEffect(() => {
    if (!playing || selectedView !== "lyrics" || draft !== null) return;
    const row = activeLine.current;
    const rect = row?.getBoundingClientRect();
    if (rect && (rect.top < 16 || rect.bottom > window.innerHeight - 16)) {
      row?.scrollIntoView({ block: "nearest" });
    }
  }, [currentLine, playing, selectedView, draft]);

  function persist(text: string, strokes: Stroke[]) {
    try { localStorage.setItem(storageKey, JSON.stringify({ lyrics: text, pattern: strokes })); }
    catch { setStorageError(true); }
  }

  function exportChordProFile() {
    const content = renderChordPro(title, capo, lines, chords);
    const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
    const link = window.document.createElement("a");
    link.href = url;
    link.download = `${title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").trim() || "song"}.cho`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function printLeadSheet() {
    window.print();
  }

  function exportMidiFile() {
    const file = createMidiFile(title, midiBpm, meter, midiChords, midiNotes);
    const url = URL.createObjectURL(new Blob([file], { type: "audio/midi" }));
    const link = window.document.createElement("a");
    link.href = url;
    link.download = `${title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").trim() || "song"}.mid`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function exportMusicXmlFile() {
    const content = renderMusicXML(title, midiBpm, meter, capo, barBoundaries, duration, chords, lines);
    const url = URL.createObjectURL(new Blob([content], { type: "application/vnd.recordare.musicxml+xml;charset=utf-8" }));
    const link = window.document.createElement("a");
    link.href = url;
    link.download = `${title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").trim() || "song"}.musicxml`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function shown(chord: ChordEvent) { return simplify ? simplifyChord(chord.symbol) : chord.symbol; }
  const current = chords[activeIndex];
  const shapes = new Map<string, ChordEvent>();
  for (const chord of chords) {
    if (chord.end_sec <= start || chord.start_sec >= end || chord.symbol === "N.C.") continue;
    if (!shapes.has(shown(chord))) shapes.set(shown(chord), chord);
  }
  if (current && current.symbol !== "N.C." && !shapes.has(shown(current))) shapes.set(shown(current), current);
  function chip(chord: ChordEvent) {
    return <button key={chord.start_sec} type="button" className="playalong-chip"
      aria-current={chord === current ? "true" : undefined}
      title={"Seek to " + chord.start_sec.toFixed(1) + " s"} onClick={() => onSeek(chord.start_sec)}>
      {shown(chord)}
    </button>;
  }

  return <section aria-label="Song practice">
    {!workspaceMode && <div className="mb-2 flex flex-wrap items-center gap-2" role="group" aria-label="Practice view">
      <button type="button" className="playalong-button" aria-pressed={selectedView === "lyrics"} onClick={() => { onViewChange(); setView("lyrics"); }}>
        <Music2 size={16} /> Play Along
      </button>
      <button type="button" className="playalong-button" aria-pressed={selectedView === "grid"} onClick={() => { onViewChange(); setView("grid"); }}>Chord Grid</button>
      <button type="button" className="playalong-button" aria-pressed={selectedView === "practice"}
        onClick={() => { onViewChange(); setView("practice"); }}>Progression</button>
    </div>}
    {selectedView === "grid" ? grid : selectedView === "practice" ? practice : (
      <div className="playalong-layout">
        <section className="studio-panel playalong-sheet">
          <header className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-2xl font-semibold">Lyrics & chords</h2>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="playalong-button" onClick={() => { setDraft(lyricSource); setInvalid(false); }}>
                <Pencil size={16} /> {lyricSource ? "Edit lyrics" : "Add timed lyrics"}
              </button>
              <button type="button" className="playalong-button" onClick={exportChordProFile}>
                <Download size={16} /> Export ChordPro
              </button>
              <button type="button" className="playalong-button" onClick={printLeadSheet}>
                <Printer size={16} /> Print / Save PDF
              </button>
              <button type="button" className="playalong-button" onClick={exportMidiFile}>
                <Download size={16} /> Export MIDI
              </button>
              <button type="button" className="playalong-button" onClick={exportMusicXmlFile}>
                <Download size={16} /> Export MusicXML
              </button>
            </div>
          </header>
          {!lyrics && catalog && <p className="mt-2 text-sm text-[#c7bfb5]">
            {catalog.trackName} · {catalog.artistName} · <a className="underline" href="https://lrclib.net/" target="_blank" rel="noreferrer">LRCLIB</a>
          </p>}
          {draft !== null ? <form className="mt-4 grid gap-2" onSubmit={(event) => {
            event.preventDefault();
            if (draft.trim() && !parseLyrics(draft).some((line) => line.text)) { setInvalid(true); return; }
            setLyrics(draft);
            persist(draft, pattern);
            setDraft(null);
          }}>
            <label htmlFor="timed-lyrics">Timed lyrics (LRC)</label>
            <textarea id="timed-lyrics" rows={8} className="w-full rounded border border-[#655b51] bg-[#141312] p-2"
              value={draft} onChange={(event) => { setDraft(event.target.value); setInvalid(false); }}
              placeholder={"[Verse]\n[00:04.00]First line\n[00:08.00]<00:08.00>Words <00:09.50>with timing"} />
            <label className="text-sm">Or choose an LRC file <input className="ml-2 max-w-full" type="file" accept=".lrc,text/plain"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void file.text().then((text) => { setDraft(text); setInvalid(false); }).catch(() => setInvalid(true));
              }} /></label>
            {invalid && <p role="alert">Use a readable LRC file or put a timestamp such as [00:04.00] before each line.</p>}
            <div className="flex gap-2">
              <button className="playalong-button" type="submit">Save lyrics</button>
              <button className="playalong-button" type="button" onClick={() => setDraft(null)}>Cancel</button>
            </div>
          </form> : plainLyrics ? <div className="mt-4 space-y-2">
            <p className="text-sm text-[#c7bfb5]">Line timing is unavailable for this recording.</p>
            <p className="whitespace-pre-wrap">{plainLyrics}</p>
          </div> : !lines.length ? <div className="mt-4 flex flex-wrap items-center gap-2 text-sm text-[#c7bfb5]" role="status">
            {trackId === "demo" ? "This demo is instrumental." :
              lookupStatus === "loading" ? "Looking up lyrics…" :
              lookupStatus === "unavailable" ? "Could not reach the lyrics provider." : "No matching lyrics found."}
            {lookupStatus === "unavailable" && <button type="button" className="playalong-button"
              onClick={() => setAttempt((value) => value + 1)}>Retry</button>}
          </div> : (
            <div className="mt-4 space-y-2">
              {lines.map((line, index) => {
                const next = lines[index + 1]?.time ?? Infinity;
                const entries = entriesByLine[index];
                return <div key={index} className="playalong-line" ref={index === currentLine ? activeLine : undefined}
                  data-active={index === currentLine}>
                  {line.section && line.section !== lines[index - 1]?.section && <h3 className="mb-2 text-sm font-semibold">{line.section}</h3>}
                  {line.words.length ? (
                    <div className="flex flex-wrap gap-x-2 gap-y-1">
                      {line.words.map((word, wordIndex) => {
                        const nextWord = line.words[wordIndex + 1]?.time ?? next;
                        const wordChanges = collapseAdjacentChordRepeats(entries.filter((chord) =>
                          (wordIndex === 0 || chord.start_sec >= word.time) && chord.start_sec < nextWord));
                        return <span key={wordIndex} className="inline-flex flex-col items-start justify-end gap-1">
                          <span className="flex flex-wrap gap-1">{wordChanges.map(chip)}</span>
                          <button type="button" className="text-left hover:underline" onClick={() => onSeek(word.time)}>{word.text}</button>
                        </span>;
                      })}
                    </div>
                  ) : <>
                    <div className="mb-1 flex flex-wrap gap-1">{entries.map(chip)}</div>
                    <button type="button" className="text-left hover:underline" onClick={() => onSeek(line.time)}>{line.text || "Instrumental"}</button>
                  </>}
                </div>;
              })}
            </div>
          )}
        </section>
        <aside className="playalong-tools grid content-start gap-2">
          <details open className="studio-panel">
            <summary className="cursor-pointer font-semibold">{section ? section + " chords" : "Chords to play"}</summary>
            <p className="my-2 text-sm text-[#c7bfb5]">Standard tuning · {capo ? "Capo " + capo : "No capo"}</p>
            <div className="grid grid-cols-3 gap-2">
              {[...shapes.entries()].map(([symbol, chord]) => {
                const options = getChord(symbol);
                const shape = options.find((item) => item.frets.every((fret, index) => fret === chord.fingering_frets[index])) ?? options[0];
                if (!shape) return null;
                return <button type="button" key={symbol} onClick={() => onSeek(chord.start_sec)}
                  className="playalong-shape" aria-label={"Seek to " + symbol}
                  aria-current={current && shown(current) === symbol ? "true" : undefined}
                  dangerouslySetInnerHTML={{ __html: renderChordSVG(shape, { accentColor: "#d9d0c5" }) }} />;
              })}
            </div>
            {!shapes.size && <p className="text-sm text-[#c7bfb5]">No chords detected here.</p>}
          </details>
          <StrummingPattern chord={current} capo={capo} pattern={pattern} bpm={Math.max(30, bpm || 120)}
            onChange={(strokes) => { setPattern(strokes); persist(lyrics, strokes); }} />
        </aside>
      </div>
    )}
    <section className="print-lead-sheet" aria-label="Printable lead sheet">
      <header className="print-lead-header">
        <h1>{title}</h1>
        <p>{capo ? `Capo ${capo}` : "No capo"} · {Math.round(bpm)} BPM</p>
      </header>
      <div className="print-lead-diagrams">
        {[...new Map(chords.filter((chord) => chord.symbol !== "N.C.").map((chord) => [shown(chord), chord])).values()]
          .map((chord) => {
            const symbol = shown(chord);
            const shapes = getChord(symbol);
            const shape = shapes.find((item) => item.frets.every((fret, index) => fret === chord.fingering_frets[index])) ?? shapes[0];
            return shape ? <div className="print-lead-diagram" key={symbol}>
              <strong>{symbol}</strong>
              <div dangerouslySetInnerHTML={{ __html: renderChordSVG(shape, {
                foreground: "#111111", background: "#ffffff", accentColor: "#111111", leftHanded,
              }) }} />
            </div> : null;
          })}
      </div>
      <div className="print-lead-lyrics">
        {leadSheetLines.length ? leadSheetLines.map((line, index) => <div className="print-lead-line" key={index}>
          {line.section && line.section !== leadSheetLines[index - 1]?.section &&
            <h2>{line.section}</h2>}
          <div className="print-lead-words">
            {line.words.length ? <>{line.words.map((word, wordIndex) => <span className="print-lead-word" key={wordIndex}>
              <span className="print-lead-chords">{word.chords.join(" ")}</span><span>{word.text}</span>
            </span>)}<span className="print-lead-chords">{line.trailingChords.join(" ")}</span></>
              : <><span className="print-lead-chords">{line.trailingChords.join(" ")}</span><span>{line.text}</span></>}
          </div>
        </div>) : chordRows.map((row, index) => <p className="print-lead-chord-row" key={index}>{row.join("     ")}</p>)}
      </div>
    </section>
    {storageError && <p role="status" className="mt-2 text-sm">This browser could not save your practice settings.</p>}
  </section>;
}
