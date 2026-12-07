"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ChordEvent } from "@/types/analysis";
import { CHORD_TYPES, NOTES, NOTE_VALUES, parseChordName } from "@/lib/chordDatabase";

export function simplifyChord(symbol: string) {
  const chord = parseChordName(symbol);
  if (!chord) return symbol;
  return chord.root + (CHORD_TYPES[chord.quality].intervals.includes(3) &&
    !CHORD_TYPES[chord.quality].intervals.includes(4) ? "m" : "");
}

export function estimateKey(chords: ChordEvent[]) {
  const weights = Array.from({ length: 12 }, () => 0);
  for (const chord of chords) {
    const parsed = parseChordName(chord.symbol);
    if (!parsed) continue;
    for (const interval of CHORD_TYPES[parsed.quality].intervals) {
      weights[(NOTE_VALUES[parsed.root] + interval) % 12] +=
        (chord.end_sec - chord.start_sec) * chord.confidence * (interval === 0 ? 2 : 1);
    }
  }
  const total = weights.reduce((sum, value) => sum + value, 0);
  if (!total) return "Unknown";
  const candidates = NOTES.flatMap((root, index) => ["major", "minor"].map((mode) => ({
    label: root + " " + mode,
    score: (mode === "major" ? [0,2,4,5,7,9,11] : [0,2,3,5,7,8,10])
      .reduce((sum, interval) => sum + weights[(index + interval) % 12] *
        (interval === 0 ? 1.3 : interval === 7 ? 1.1 : 1), 0),
  })));
  return candidates.sort((a, b) => b.score - a.score)[0].label;
}

function groupPhrases(chords: ChordEvent[]) {
  const phrases: { start: number; length: number; repeats: number; label: string }[] = [];
  const signature = (start: number, length: number) => chords.slice(start, start + length)
    .map((chord) => chord.symbol + ":" + Math.round((chord.end_sec - chord.start_sec) * 2)).join("|");

  const periodAt = (start: number) => [1, 2, 3, 4, 6, 8].find((size) =>
    start + size * 2 <= chords.length && signature(start, size) === signature(start + size, size));

  for (let start = 0; start < chords.length;) {
    const remaining = chords.length - start;
    const period = periodAt(start);
    const upcoming = Array.from({ length: Math.min(7, remaining - 1) }, (_, index) => index + 1)
      .find((offset) => periodAt(start + offset) !== undefined);
    const length = period ?? upcoming ?? Math.min(8, remaining);
    const pattern = signature(start, length);
    let repeats = 1;
    while (start + (repeats + 1) * length <= chords.length &&
      signature(start + repeats * length, length) === pattern) repeats++;
    const label = `Phrase ${phrases.length + 1}`;
    phrases.push({ start, length, repeats, label });
    start += length * repeats;
  }
  return phrases;
}

interface ProgressionProps {
  chords: ChordEvent[];
  soundingChords: ChordEvent[];
  beats: number[];
  boundaries?: number[];
  meter?: string;
  bpm: number;
  activeIndex: number;
  playing: boolean;
  transpose: number;
  capo: number;
  suggestedCapo: number;
  simplify: boolean;
  onSimplify: (value: boolean) => void;
  onTranspose: (value: number) => void;
  onCapo: (value: number) => void;
  onSeek: (index: number) => void;
  onEdit: (index: number) => void;
  onAlternative: (index: number, symbol: string) => void;
}

export function StudioSwitch({ checked, onChange, children, title }: {
  checked: boolean; onChange: (value: boolean) => void; children: ReactNode; title?: string;
}) {
  return <button type="button" role="switch" aria-checked={checked} title={title}
    className="studio-switch" onClick={() => onChange(!checked)}>
    <span aria-hidden="true" className="studio-switch-track" />{children}
  </button>;
}

export function ChordProgression({
  chords, soundingChords, beats, boundaries, meter, bpm, activeIndex, playing, transpose, capo,
  suggestedCapo, simplify, onSimplify, onTranspose, onCapo, onSeek, onEdit, onAlternative,
}: ProgressionProps) {
  const phrases = useMemo(() => groupPhrases(chords), [chords]);
  const key = useMemo(() => estimateKey(soundingChords), [soundingChords]);
  const [selected, setSelected] = useState<number | null>(null);
  const [filters, setFilters] = useState({ uncertain: false, short: false, noChord: false });
  const [hiddenSymbols, setHiddenSymbols] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const active = useRef<HTMLButtonElement | null>(null);
  const cells = useRef(new Map<number, HTMLButtonElement>());
  const current = chords[activeIndex];
  const opened = selected === null ? null : chords[selected];

  const symbols = useMemo(() => [...new Set(chords.map((chord) =>
    simplify ? simplifyChord(chord.symbol) : chord.symbol))], [chords, simplify]);
  const visible = useMemo(() => chords.map((chord) => {
    if (hiddenSymbols.includes(simplify ? simplifyChord(chord.symbol) : chord.symbol)) return false;
    if (chord.symbol === "N.C.") return !filters.noChord;
    if (filters.uncertain && chord.confidence < 0.72) return false;
    const firstBeat = beats.findIndex((beat) => beat >= chord.start_sec - 0.03);
    const interval = firstBeat >= 0 ? beats[firstBeat + 1] - beats[firstBeat] : NaN;
    const beatLength = interval > 0 ? interval : 60 / (bpm > 0 ? bpm : 120);
    return !filters.short || chord.end_sec - chord.start_sec + 0.03 >= beatLength;
  }), [chords, beats, bpm, filters, hiddenSymbols, simplify]);
  const visibleCount = visible.filter(Boolean).length;

  useEffect(() => {
    if (!playing) return;
    const rect = active.current?.getBoundingClientRect();
    if (rect && (rect.top < 8 || rect.bottom > window.innerHeight - 8)) {
      active.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }, [activeIndex, playing, visible]);

  function barNumber(seconds: number) {
    if (boundaries?.length) return Math.max(0, boundaries.findLastIndex((edge) => edge <= seconds + .03)) + 1;
    const perBar = Number(meter?.split("/")[0]) || 4;
    return Math.floor((beatNumber(seconds) - 1) / perBar) + 1;
  }
  function beatNumber(seconds: number) {
    if (!beats.length) return Math.floor(seconds * bpm / 60) + 1;
    let index = 0;
    while (index + 1 < beats.length && beats[index + 1] <= seconds + 0.03) index++;
    return index + 1;
  }
  function beatWithinBar(seconds: number) {
    const perBar = Number(meter?.split("/")[0]) || 4;
    return ((beatNumber(seconds) - 1) % perBar) + 1;
  }
  function positionLabel(index: number, chord: ChordEvent) {
    const previous = chords.slice(0, index).findLastIndex((_, previousIndex) => visible[previousIndex]);
    const bar = barNumber(chord.start_sec);
    return previous >= 0 && barNumber(chords[previous].start_sec) === bar
      ? `Beat ${beatWithinBar(chord.start_sec)}` : `Bar ${bar}`;
  }

  return (
    <section className="studio-panel chord-sheet" aria-labelledby="progression-title">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="progression-title" className="text-2xl font-semibold">Chord progression</h2>
          <p className="text-sm text-[#c7bfb5]">Sections and key are estimated.</p>
        </div>
        <button type="button" className="studio-switch" role="switch" aria-checked={simplify}
          aria-label="Simplified chord names" title="Show simpler playable chord names"
          onClick={() => onSimplify(!simplify)}>
          <span aria-hidden="true" className="studio-switch-track" />{simplify ? "Simplified" : "Original"}
        </button>
      </header>
      <div className="chord-sheet-meta">
        <span title="Estimated sounding key">Key <strong>{key}</strong></span>
        <div className="flex items-center gap-2" role="group" aria-label="Transpose">
          <span>Transpose</span>
          <button type="button" title="Down one semitone" aria-label="Down one semitone"
            disabled={transpose <= -11} onClick={() => onTranspose(transpose - 1)}>−1</button>
          <button type="button" title="Reset transpose" aria-label="Reset transpose"
            onClick={() => onTranspose(0)}>{transpose > 0 ? "+" : ""}{transpose}</button>
          <button type="button" title="Up one semitone" aria-label="Up one semitone"
            disabled={transpose >= 11} onClick={() => onTranspose(transpose + 1)}>+1</button>
        </div>
        <label className="flex items-center gap-2">Capo
          <select value={capo} onChange={(event) => onCapo(Number(event.target.value))}>
            {Array.from({ length: 8 }, (_, fret) =>
              <option key={fret} value={fret}>
                {fret ? "Fret " + fret : "Off"}{fret === suggestedCapo ? " (suggested)" : ""}
              </option>)}
          </select>
        </label>
        <span title="Calibrated confidence is shown when a labeled calibration file is configured.">
          Confidence <strong>{current && current.symbol !== "N.C."
            ? Math.round((current.calibrated_confidence ?? current.confidence) * 100) + "%" : "—"}</strong>
          {current?.raw_confidence != null && current.calibrated_confidence != null &&
            <small className="ml-1">(raw {Math.round(current.raw_confidence * 100)}%)</small>}
        </span>
      </div>
      <details className="rounded-lg border border-[#45403a] px-3 py-2">
        <summary className="cursor-pointer text-sm font-semibold">
          Filter chords <span className="ml-2 font-normal text-[#c7bfb5]">{visibleCount} of {chords.length} shown</span>
        </summary>
        <div className="mt-2 flex flex-wrap items-center gap-4">
          <StudioSwitch checked={filters.uncertain} onChange={(uncertain) =>
            setFilters((previous) => ({ ...previous, uncertain }))}>Hide low confidence</StudioSwitch>
          <StudioSwitch checked={filters.short} onChange={(short) =>
            setFilters((previous) => ({ ...previous, short }))}>Hide shorter than one beat</StudioSwitch>
          <StudioSwitch checked={filters.noChord} onChange={(noChord) =>
            setFilters((previous) => ({ ...previous, noChord }))}>Hide no-chord markers</StudioSwitch>
          <button type="button" className="studio-repeat"
            onClick={() => {
              setFilters({ uncertain: false, short: false, noChord: false });
              setHiddenSymbols([]);
            }}>Show all</button>
        </div>
        {symbols.length > 0 && <div className="mt-2 flex flex-wrap items-center gap-2" role="group" aria-label="Hide specific chords">
          <span className="text-sm text-[#c7bfb5]">Hide specific chords</span>
          {symbols.map((symbol) => <button type="button" key={symbol}
            className="studio-repeat aria-pressed:line-through aria-pressed:opacity-70"
            aria-label={"Hide " + symbol} aria-pressed={hiddenSymbols.includes(symbol)}
            onClick={() => setHiddenSymbols((prior) => prior.includes(symbol)
              ? prior.filter((item) => item !== symbol) : [...prior, symbol])}>{symbol}</button>)}
        </div>}
      </details>
      {chords.length > 0 && visibleCount === 0 && <p>No chords match these filters.</p>}
      {!chords.length && <p>No chord changes detected.</p>}
      {phrases.map(({ start, length, repeats, label }) => {
        const containsActive = activeIndex >= start && activeIndex < start + length * repeats;
        const firstVisible = visible.slice(start, start + length * repeats).findIndex(Boolean);
        if (firstVisible < 0) return null;
        const activeOccurrence = containsActive ? Math.floor((activeIndex - start) / length) : -1;
        const activeStart = start + activeOccurrence * length;
        const occurrence = activeOccurrence >= 0 && visible.slice(activeStart, activeStart + length).some(Boolean)
          ? activeOccurrence : Math.floor(firstVisible / length);
        const visibleStart = expanded[start] ? start : start + occurrence * length;
        const count = expanded[start] ? length * repeats : length;
        if (!visible.slice(visibleStart, visibleStart + count).some(Boolean)) return null;
        return <div key={start} className="space-y-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-[#c7bfb5]">{label}</h3>
            {repeats > 1 && <button type="button" className="studio-repeat" aria-expanded={!!expanded[start]}
              title={expanded[start] ? "Collapse repeats" : "Show all repetitions"}
              onClick={() => setExpanded((prior) => ({ ...prior, [start]: !prior[start] }))}>×{repeats}</button>}
          </div>
          <ol className="chord-sheet-grid">
            {chords.slice(visibleStart, visibleStart + count).map((chord, offset) => {
              const index = visibleStart + offset;
              if (!visible[index]) return null;
              const uncertain = chord.symbol !== "N.C." && (chord.low_confidence === true || chord.confidence < 0.72);
              const symbol = simplify ? simplifyChord(chord.symbol) : chord.symbol;
              return <li key={index} className="min-w-0">
                <button type="button" ref={(element) => {
                  if (element) cells.current.set(index, element);
                  else cells.current.delete(index);
                  if (index === activeIndex) active.current = element;
                }} className="chord-cell" data-past={activeIndex >= 0 && index < activeIndex}
                  data-uncertain={uncertain} aria-current={index === activeIndex ? "true" : undefined}
                  onClick={() => { onSeek(index); setSelected(uncertain ? index : null); }}
                  aria-label={symbol + ", " + positionLabel(index, chord) + (uncertain ? ", low confidence" : "")}>
                  <strong>{symbol}</strong>
                  <span>{positionLabel(index, chord)}</span>
                </button>
              </li>;
            })}
          </ol>
          {selected !== null && opened && selected >= visibleStart && selected < visibleStart + count && visible[selected] && (
            <div className="studio-popover" role="group" aria-label="Chord alternatives"
              onKeyDown={(event) => {
                if (event.key === "Escape") { setSelected(null); cells.current.get(selected)?.focus(); }
              }}>
              <p className="text-sm">Possible alternatives for {opened.symbol}</p>
              {(() => {
                const parsed = parseChordName(opened.symbol);
                if (!parsed) return null;
                const suggestions = opened.alternatives?.length ? opened.alternatives :
                  ["", "m", "7", "maj7", "sus2"].map((quality) => parsed.root + quality);
                return suggestions.filter((symbol) => symbol !== opened.symbol).slice(0, 3)
                  .map((symbol) => <button type="button" key={symbol} onClick={() => {
                    onAlternative(selected, symbol);
                    setSelected(null);
                    cells.current.get(selected)?.focus();
                  }}>{symbol}</button>);
              })()}
              <button type="button" onClick={() => { onEdit(selected); setSelected(null); }}>Edit chord and timing</button>
              <button type="button" onClick={() => { setSelected(null); cells.current.get(selected)?.focus(); }}>Close</button>
            </div>
          )}
        </div>;
      })}
    </section>
  );
}
