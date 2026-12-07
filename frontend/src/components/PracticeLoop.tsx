"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ChordEvent, TrackAnalysis } from "@/types/analysis";
import type { LoopRegion } from "@/types/analysis";
import { getChord, parseChordName, transposeChord } from "@/lib/chordDatabase";
import { analyzePracticeLoop } from "@/lib/practiceLoop";
import { recordCleanPracticePass } from "@/lib/guidedPractice";
import { ChordChangeTrainer } from "@/components/ChordChangeTrainer";
import { appendEditGroup, foldEffectiveOperations, readTrackEdits, subscribeToEditChanges } from "@/lib/editOverlay";
import type { EditResolution } from "@/lib/editOverlay";
import { estimateKey } from "./ChordProgression";
import { PracticeProgress } from "@/components/PracticeProgress";
import { addPracticeTime, emptyPracticeProgress, loadPracticeProgress, recordLoopCompletions, recordPassRating, savePracticeProgress } from "@/lib/practiceProgress";
import type { TrackPracticeProgress } from "@/lib/practiceProgress";

type Arrangement = NonNullable<TrackAnalysis["arrangement"]>;

export function PracticeLoop({
  trackId, chords, bpm, meter, beats, duration, arrangement, boundaries = [], transpose,
  capo, leftHanded = false, time, playing, detail, keyEstimate, chromaKey, chordKey, keySource, editResolutions = [],
  loop, playbackRate, loopPassCounter, metronomeEnabled, onToggleMetronome,
  onStartGuidedPractice, onPlaybackRate,
  onLoop, onCapo, onSeek, onTranspose, onPreviewChord,
}: {
  trackId: string; chords: ChordEvent[]; bpm: number; meter: string; beats: number[]; duration: number;
  keyEstimate?: string | null; chromaKey?: string | null; chordKey?: string | null;
  keySource?: "chroma" | "chords" | "chroma+chords" | null;
  editResolutions?: EditResolution[];
  arrangement?: Arrangement | null; boundaries?: number[]; transpose: number; capo: number; leftHanded?: boolean;
  loop: LoopRegion; playbackRate: number; loopPassCounter: number;
  metronomeEnabled: boolean; onToggleMetronome: () => void;
  time: number; playing: boolean; detail: ReactNode;
  onStartGuidedPractice: (startingRate: number) => void; onPlaybackRate: (rate: number) => void;
  onLoop: (start: number, end: number) => void; onCapo: (fret: number) => void;
  onPreviewChord: (symbol: string | null) => void; onSeek: (time: number, chord?: string) => void; onTranspose: (value: number) => void;
}) {
  const result = useMemo(() => analyzePracticeLoop(chords, bpm, meter, beats, duration), [chords, bpm, meter, beats, duration]);
  const cached = arrangement?.progression.length ? arrangement : null;
  const cacheStart = cached?.repeat_starts[0] ?? 0;
  const sequence = cached?.progression.map((item) => transposeChord(item.chord, transpose) ?? item.chord)
    ?? result.progression.map((item) => item.chord);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [showEdits, setShowEdits] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [original, setOriginal] = useState(false);
  const [compare, setCompare] = useState(false);
  const [follow, setFollow] = useState(true);
  const [guided, setGuided] = useState(false);
  const [startingRate, setStartingRate] = useState(0.65);
  const [rateStep, setRateStep] = useState(0.05);
  const [passesRequired, setPassesRequired] = useState(3);
  const [cleanPasses, setCleanPasses] = useState(0);
  const [pendingPasses, setPendingPasses] = useState(0);
  const [guidedMessage, setGuidedMessage] = useState("");
  const [progress, setProgress] = useState<TrackPracticeProgress>(() => emptyPracticeProgress(trackId));
  const [progressReady, setProgressReady] = useState(false);
  const context = useRef<AudioContext | null>(null);
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const lastStroke = useRef("");
  const lastLoopPass = useRef(loopPassCounter);
  const barCount = sequence.length;
  const first = cached ? boundaries[cacheStart] : result.sections[0]?.start;
  const end = cached ? boundaries[cacheStart + barCount] : result.sections[0]?.end;
  const validLoop = first !== undefined && end !== undefined && end > first && barCount > 0;
  const cacheBar = boundaries.findLastIndex((edge) => edge <= time);
  const occurrence = cached?.repeat_starts.find((start) => cacheBar >= start && cacheBar < start + barCount);
  const legacyInside = validLoop && time >= first && time < end;
  const slot = cached ? occurrence === undefined ? -1 : cacheBar - occurrence
    : legacyInside ? Math.min(barCount - 1, Math.floor((time - first) * barCount / (end - first))) : -1;
  const actualBar = cached ? cacheBar : slot;
  const pattern = (cached?.strumming.pattern || result.strumming.pattern.split("\n")[0] || "D - D U - U D U")
    .split(/\s+/).filter(Boolean);
  const beatsPerBar = Number(meter.split("/")[0]) || 4;
  const beatsPerChange = cached?.beats_per_change ?? beatsPerBar;
  const slotsPerChange = Math.min(pattern.length, beatsPerChange * 2);
  const phaseOffset = slot >= 0 ? (slot * slotsPerChange) % pattern.length : 0;
  const signature = (cached?.progression.map(({ chord }) => chord) ??
    sequence.map((chord) => transposeChord(chord, -transpose) ?? chord)).join("|");

  function symbolAt(index: number) {
    const edit = edits[signature + ":" + index];
    return edit ? transposeChord(edit, transpose) ?? edit : sequence[index];
  }

  const barStart = cached ? boundaries[actualBar] : validLoop && slot >= 0 ? first + (end - first) * slot / barCount : 0;
  const barEnd = cached ? boundaries[actualBar + 1] : validLoop && slot >= 0 ? first + (end - first) * (slot + 1) / barCount : 0;
  const phase = playing && slot >= 0 && barEnd > barStart ? (phaseOffset + Math.min(slotsPerChange - 1,
    Math.floor((time - barStart) * slotsPerChange / (barEnd - barStart)))) % pattern.length : -1;
  const stroke = pattern[phase];
  const activeSymbol = slot >= 0 ? symbolAt(slot) : "";
  const editedCount = new Set(sequence.map((_, index) => symbolAt(index))).size;
  const displayCapo = transpose ? result.capo : cached?.capo ?? result.capo;
  const hasLoopRegion = loop.startSec !== null && loop.endSec !== null && loop.endSec > loop.startSec;
  const progressStart = loop.enabled && hasLoopRegion ? loop.startSec! : validLoop && first !== undefined ? first : null;
  const progressEnd = loop.enabled && hasLoopRegion ? loop.endSec! : validLoop && end !== undefined ? end : null;
  const activeSongBar = Math.max(0, boundaries.findLastIndex((edge) => edge <= time));
  const wholeSongBars = Math.max(0, boundaries.length - 1);

  useEffect(() => {
    if (!follow || !playing || !wholeSongBars) return;
    timelineRef.current?.querySelector<HTMLElement>(`[data-bar-index="${activeSongBar}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
  }, [follow, playing, activeSongBar, wholeSongBars]);

  useEffect(() => {
    setProgress(loadPracticeProgress(trackId));
    setProgressReady(true);
  }, [trackId]);

  useEffect(() => {
    if (!progressReady) return;
    try { savePracticeProgress(progress); } catch { setError("This browser could not save practice progress."); }
  }, [progress, progressReady]);

  useEffect(() => {
    if (!playing || !progressReady) return;
    const timer = window.setInterval(() => setProgress((current) => addPracticeTime(current, 1)), 1000);
    return () => window.clearInterval(timer);
  }, [playing, progressReady]);

  useEffect(() => {
    const completed = loopPassCounter - lastLoopPass.current;
    lastLoopPass.current = loopPassCounter;
    if (completed > 0 && progressStart !== null && progressEnd !== null) {
      setProgress((current) => recordLoopCompletions(current, progressStart, progressEnd, completed));
    }
    if (completed > 0 && guided && playing && loop.enabled) {
      setPendingPasses((count) => Math.min(8, count + completed));
    }
  }, [loopPassCounter, guided, playing, loop.enabled, progressStart, progressEnd]);

  useEffect(() => {
    if (guided && !loop.enabled) {
      setGuided(false);
      setPendingPasses(0);
      setGuidedMessage("Guided practice stopped because looping was turned off.");
    }
  }, [guided, loop.enabled]);

  function startGuidedPractice() {
    if (!hasLoopRegion) return;
    lastLoopPass.current = loopPassCounter;
    setCleanPasses(0);
    setPendingPasses(0);
    setGuided(true);
    setGuidedMessage("Looping at the selected starting speed. Mark each completed pass clean or missed.");
    onStartGuidedPractice(startingRate);
  }

  function markCleanPass() {
    if (!pendingPasses) return;
    if (progressStart !== null && progressEnd !== null) {
      setProgress((current) => recordPassRating(current, progressStart, progressEnd, true));
    }
    const result = recordCleanPracticePass(playbackRate, cleanPasses, passesRequired, rateStep);
    setPendingPasses((count) => Math.max(0, count - 1));
    setCleanPasses(result.cleanPasses);
    if (result.advanced) onPlaybackRate(result.playbackRate);
    if (result.finished) {
      setGuided(false);
      setGuidedMessage(result.advanced
        ? `Full speed reached (${result.playbackRate.toFixed(2)}×). Nice work.`
        : "Full speed reached. Nice work.");
    } else if (result.advanced) {
      setGuidedMessage(`Speed increased to ${result.playbackRate.toFixed(2)}×. Keep going.`);
    } else {
      setGuidedMessage(`Clean pass recorded: ${result.cleanPasses} of ${passesRequired}.`);
    }
  }

  function markMissedPass() {
    if (!pendingPasses) return;
    if (progressStart !== null && progressEnd !== null) {
      setProgress((current) => recordPassRating(current, progressStart, progressEnd, false));
    }
    setPendingPasses((count) => Math.max(0, count - 1));
    setCleanPasses(0);
    setGuidedMessage("Pass marked missed. The clean-pass count has reset.");
  }

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const document = await readTrackEdits(trackId);
        if (cancelled) return;
        const next: Record<string, string> = {};
        const unresolved = new Set(editResolutions.filter((item) => item.status === "unresolved").map((item) => item.opId));
        for (const operation of foldEffectiveOperations(document.operations)) {
          if (operation.type !== "chord.repeatSet" || unresolved.has(operation.opId)) continue;
          const key = operation.payload.signature, slot = operation.payload.slot, chord = operation.payload.symbol;
          if (typeof key === "string" && Number.isInteger(slot) && typeof chord === "string") next[`${key}:${slot}`] = chord;
        }
        setEdits(next);
      } catch { if (!cancelled) setEdits({}); }
    };
    void load();
    const unsubscribe = subscribeToEditChanges(trackId, () => void load());
    return () => {
      cancelled = true;
      unsubscribe();
      const audio = context.current;
      context.current = null;
      if (audio && audio.state !== "closed") void audio.close();
    };
  }, [trackId, editResolutions]);

  useEffect(() => {
    if (!playing || phase < 0) { lastStroke.current = ""; return; }
    if (!compare || original || !activeSymbol) return;
    const audio = context.current;
    const key = actualBar + ":" + phase;
    if (!audio || audio.state !== "running" || lastStroke.current === key) return;
    lastStroke.current = key;
    if (stroke !== "D" && stroke !== "U") return;
    const shape = getChord(activeSymbol)[0];
    if (!shape) return;
    const pitches = shape.frets.flatMap((fret, index) => fret >= 0 ? [fret + [40, 45, 50, 55, 59, 64][index]] : []);
    if (stroke === "U") pitches.reverse();
    pitches.forEach((pitch, index) => {
      const when = audio.currentTime + index * .008;
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = "triangle";
      oscillator.frequency.value = 440 * 2 ** ((pitch - 69) / 12);
      gain.gain.setValueAtTime(.035, when);
      gain.gain.exponentialRampToValueAtTime(.001, when + .17);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(when);
      oscillator.stop(when + .18);
    });
  }, [actualBar, phase, stroke, activeSymbol, compare, playing, original]);

  useEffect(() => {
    if (playing) onPreviewChord(original ? null : activeSymbol || null);
  }, [playing, activeSymbol, original, onPreviewChord]);

  async function toggleComparison() {
    if (compare) { setCompare(false); return; }
    try {
      const audio = context.current ?? new AudioContext();
      context.current = audio;
      await audio.resume();
      setCompare(true);
      lastStroke.current = "";
    } catch { setError("Could not start the comparison audio."); }
  }

  function seekBar(index: number) {
    if (!validLoop) return;
    const start = cached ? boundaries[(occurrence ?? cacheStart) + index] : first + (end - first) * index / barCount;
    onSeek(start, symbolAt(index));
  }

  return <section className="studio-panel space-y-4" aria-labelledby="practice-loop-title">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="practice-loop-title" className="text-2xl font-semibold">Chord progression</h2>
        {cached && <span className="studio-repeat" title="Number of matching repeats found for this loop">Loop ×{cached.repeat_starts.length}</span>}
      </div>
      <button className="studio-switch" type="button" role="switch" aria-checked={original}
        aria-label="Show original chord timeline" title="Switch between section loops and the original chord timeline"
        onClick={() => { onPreviewChord(null); setOriginal(!original); }}>
        <span aria-hidden="true" className="studio-switch-track" />{original ? "Original timeline" : "Section loops"}
      </button>
    </header>
    <details className="rounded-lg border border-[#51483e] bg-[#171513] p-3">
      <summary className="cursor-pointer font-semibold">Guided practice</summary>
      <div className="mt-3 space-y-3">
        <p className="text-sm text-[#c7bfb5]">
          Start a loop slowly. After each pass, mark it clean; the speed rises after your chosen number of clean passes.
        </p>
        <div className="flex flex-wrap items-end gap-4">
          <label className="grid gap-1 text-sm">
            Starting speed <span>{startingRate.toFixed(2)}×</span>
            <input aria-label="Guided starting speed" type="range" min="0.5" max="1" step="0.05"
              value={startingRate} disabled={guided}
              onChange={(event) => setStartingRate(Number(event.target.value))} />
          </label>
          <label className="grid gap-1 text-sm">
            Increase by
            <input aria-label="Guided speed increase" className="w-24 rounded border border-[#655b51] bg-[#141312] p-2"
              type="number" min="0.01" max="0.2" step="0.01" value={rateStep}
              onChange={(event) => setRateStep(Math.max(0.01, Math.min(0.2, Number(event.target.value) || 0.01)))} />
          </label>
          <label className="grid gap-1 text-sm">
            Clean passes before speeding up
            <input aria-label="Clean passes before speeding up" className="w-24 rounded border border-[#655b51] bg-[#141312] p-2"
              type="number" min="1" max="8" step="1" value={passesRequired}
              onChange={(event) => {
                setPassesRequired(Math.max(1, Math.min(8, Math.floor(Number(event.target.value) || 1))));
                setCleanPasses(0);
              }} />
          </label>
        </div>
        {!guided ? <button className="playalong-button" type="button" disabled={!hasLoopRegion}
          onClick={startGuidedPractice}>Start guided practice</button> : <div className="flex flex-wrap items-center gap-2">
          <span aria-label="Guided practice progress" className="text-sm">
            Speed {playbackRate.toFixed(2)}× · Clean passes {cleanPasses}/{passesRequired}
            {pendingPasses > 0 ? ` · ${pendingPasses} completed loop${pendingPasses === 1 ? "" : "s"} to review` : ""}
          </span>
          <button className="playalong-button" type="button" disabled={!pendingPasses}
            onClick={markCleanPass}>Mark completed pass clean</button>
          <button className="playalong-button" type="button" disabled={!pendingPasses}
            onClick={markMissedPass}>Mark missed · reset count</button>
          <button className="playalong-button" type="button" onClick={() => {
            setGuided(false); setPendingPasses(0); setCleanPasses(0); setGuidedMessage("Guided practice stopped.");
          }}>Stop guided practice</button>
        </div>}
        {!hasLoopRegion && <p className="text-sm text-[#c7bfb5]">Choose a section loop or set A and B points first.</p>}
        <p aria-live="polite" className="text-sm text-[#c7bfb5]">{guidedMessage}</p>
      </div>
    </details>
    <PracticeProgress trackId={trackId} progress={progress} onImport={setProgress} />
    <ChordChangeTrainer chords={chords} bpm={bpm} meter={meter} duration={duration} capo={capo} leftHanded={leftHanded}
      metronomeEnabled={metronomeEnabled} onToggleMetronome={onToggleMetronome} onLoop={onLoop} />
    <section className="studio-panel song-timeline" aria-label="Whole-song timeline">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div><h2 className="font-semibold">Song map</h2><p className="text-sm">Select a bar to seek. Colors mark estimated sections.</p></div>
        <button type="button" role="switch" aria-checked={follow} className="studio-switch"
          title="Keep the active bar in view while the song plays" onClick={() => setFollow((value) => !value)}>
          <span aria-hidden="true" className="studio-switch-track" />Follow {follow ? "on" : "off"}
        </button>
      </header>
      {wholeSongBars ? <div className="practice-timeline-track" ref={timelineRef} role="group" aria-label="Song bars">
        {Array.from({ length: wholeSongBars }, (_, barIndex) => {
          const sectionIndex = cached?.section_ranges?.findIndex(([start, end]) => barIndex >= start && barIndex < end) ?? -1;
          const sectionName = sectionIndex >= 0 ? cached?.sections[sectionIndex]?.name : "Unlabeled section";
          return <button key={barIndex} type="button" data-bar-index={barIndex}
            data-section={sectionIndex >= 0 ? sectionIndex % 6 : "none"}
            aria-current={playing && activeSongBar === barIndex ? "true" : undefined}
            title={`Bar ${barIndex + 1} · ${sectionName ?? "Section"}`}
            aria-label={`Seek to bar ${barIndex + 1}, ${sectionName ?? "unlabeled section"}`}
            onClick={() => onSeek(boundaries[barIndex], chords.find((chord) => chord.start_sec >= boundaries[barIndex])?.symbol)}>
            <span>{barIndex + 1}</span>
          </button>;
        })}
      </div> : <p role="status">Bar positions are not available for this song yet.</p>}
    </section>
    <div className="chord-sheet-meta text-sm">
      <span title={keySource ? `Chroma: ${chromaKey ?? "unknown"}; chord-derived: ${chordKey ?? "unknown"}` : undefined}>
        Key <strong>{!transpose ? cached?.key ?? keyEstimate ?? estimateKey(chords) : estimateKey(chords)}</strong>
        {keySource && <small className="ml-1 opacity-70">({keySource === "chroma+chords" ? "chroma + chord agreement" : `${keySource}-derived`})</small>}
      </span>
      <span>{bpm.toFixed(1)} BPM</span>
      <span title="Repeat fit estimates how many bars support this loop; it is not chord accuracy.">Fit <strong>{Math.round((cached?.confidence ?? result.confidence) * 100)}%</strong></span>
      {!original && <>
        <label>Capo <select value={capo} onChange={(event) => onCapo(Number(event.target.value))}>
          {Array.from({ length: 8 }, (_, i) => <option key={i} value={i}>{i || "Off"}{i === displayCapo ? " (suggested)" : ""}</option>)}
        </select></label>
        <div className="flex gap-2" role="group" aria-label="Transpose">
          <button type="button" disabled={transpose <= -11} onClick={() => onTranspose(transpose - 1)} aria-label="Transpose down">−1</button>
          <button type="button" onClick={() => onTranspose(0)} aria-label="Reset transpose">{transpose || 0}</button>
          <button type="button" disabled={transpose >= 11} onClick={() => onTranspose(transpose + 1)} aria-label="Transpose up">+1</button>
        </div>
      </>}
    </div>
    {original ? detail : <>
      {cached?.sections.length ? <>
        <div className="grid gap-3">{cached.sections.map((section, index) => {
          const sectionRange = cached.section_ranges?.[index];
          const start = cached.section_occurrences?.[index]?.[0] ?? sectionRange?.[0] ?? cacheStart;
          const length = section.loop_length_bars ?? section.progression.length;
          const startSec = boundaries[start], endSec = boundaries[start + length];
          const confidence = section.repeat_fit ?? section.confidence ?? 0;
          const activeSection = playing && startSec !== undefined && endSec !== undefined && time >= startSec && time < endSec;
          const sectionBar = activeSection
            ? Math.min(length - 1, boundaries.findLastIndex((edge) => edge <= time) - start) : -1;
          const sectionBarStart = sectionBar >= 0 ? boundaries[start + sectionBar] : 0;
          const sectionBarEnd = sectionBar >= 0 ? boundaries[start + sectionBar + 1] : 0;
          const sectionPhase = sectionBar >= 0 && sectionBarEnd > sectionBarStart
            ? Math.min(pattern.length - 1, Math.floor((time - sectionBarStart) * pattern.length /
              (sectionBarEnd - sectionBarStart))) : -1;
          return <article key={section.name} className="space-y-3 rounded-xl border border-[#51483e] bg-[#171513] p-4">
            <header className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2"><h3 className="text-lg font-semibold">{section.name}</h3>
                <span className="studio-repeat" title="Repeat fit measures loop support, not chord accuracy.">{section.low_confidence ? "Suggested · low confidence" : `Repeat fit ${Math.round(confidence * 100)}%`}</span>
              </div>
              {startSec !== undefined && endSec !== undefined && endSec > startSec &&
                <button type="button" className="playalong-button" title={`Set A–B to this ${length}-bar section and enable looping`}
                  onClick={() => onLoop(startSec, endSec)}>Loop Section</button>}
            </header>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{section.progression.map((originalChord, bar) => {
              const sectionSignature = section.progression.join("|");
              const editedChord = edits[sectionSignature + ":" + bar] ?? originalChord;
              const chord = transposeChord(editedChord, transpose - capo) ?? editedChord;
              return <div key={`${bar}-${chord}`} className="chord-cell text-center"><strong>{chord}</strong><span>| {bar + 1} |</span></div>;
            })}</div>
            <div className="flex flex-wrap gap-2" role="group" aria-label={`${section.name} strumming pattern`}>
              {pattern.map((value, slotIndex) => <span key={slotIndex} className="playalong-stroke min-w-8" data-active={sectionPhase === slotIndex}>
                <strong>{value === "D" ? "↓" : value === "U" ? "↑" : value === "x" ? "×" : "·"}</strong>
                <span>{slotIndex % 2 ? "&" : slotIndex / 2 + 1}</span>
              </span>)}
            </div>
          </article>;
        })}</div>
        <div className="flex flex-wrap gap-2">
          <button className="playalong-button" type="button" aria-pressed={showEdits} onClick={() => {
            setShowEdits(!showEdits); setEditing(null);
          }}>Edit chords</button>
          <button className="playalong-button" type="button" aria-pressed={compare} onClick={() => void toggleComparison()}>
            {compare ? "B · Original + chord guide" : "A · Original audio"}
          </button>
        </div>
      </> : validLoop ? <>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {sequence.map((_, index) => {
            const chord = symbolAt(index);
            return <div key={index} className="space-y-1">
              <button type="button" className="chord-cell" aria-current={slot === index ? "true" : undefined}
                onClick={() => seekBar(index)}><strong>{transposeChord(chord, -capo) ?? chord}</strong>
                <span>{beatsPerChange < beatsPerBar ? "Change " : "Bar "}{index + 1}{capo ? " · Sounds " + chord : ""}</span></button>
              {showEdits && <button type="button" className="text-sm underline" onClick={() => {
                setEditing(index); setDraft(chord); setError("");
              }}>Edit {beatsPerChange < beatsPerBar ? "change" : "bar"} {index + 1}</button>}
            </div>;
          })}
        </div>
        {editing !== null && <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => {
          event.preventDefault();
          const chord = parseChordName(draft)?.name;
          if (!chord) { setError("Enter a supported chord name."); return; }
          const count = new Set(sequence.map((_, index) => index === editing ? chord : symbolAt(index))).size;
          if (count > 5 && count > editedCount) { setError("A practice loop can use up to five chord names."); return; }
          const originalChord = transposeChord(chord, -transpose) ?? chord;
          const targetBars = (cached?.repeat_starts.length ? cached.repeat_starts : [cacheStart])
            .flatMap((startBar) => {
              const startSec = boundaries[startBar + editing];
              const endSec = boundaries[startBar + editing + 1];
              return startSec !== undefined && endSec !== undefined && endSec > startSec
                ? [{ startSec, endSec }] : [];
            });
          if (!targetBars.length) { setError("The repeated chord time ranges could not be rebuilt."); return; }
          const next = { ...edits, [signature + ":" + editing]: originalChord };
          setEdits(next);
          void appendEditGroup(trackId, [{ type: "chord.repeatSet",
            anchor: { ...targetBars[0], toleranceBeats: 0.5 },
            payload: { signature, slot: editing, sourceSymbol: sequence[editing], symbol: originalChord, targets: targetBars },
          }]).catch((saveError) => setError(saveError instanceof Error ? saveError.message : "Could not save this edit."));
          setEditing(null);
        }}>
          <label>Sounding chord <input value={draft} onChange={(event) => setDraft(event.target.value)}
            className="w-24 rounded border border-[#655b51] bg-[#141312] p-2" /></label>
          <button className="playalong-button" type="submit">Apply to all repeats</button>
          <button className="playalong-button" type="button" onClick={() => setEditing(null)}>Cancel</button>
        </form>}
        <div className="flex flex-wrap gap-2" role="group" aria-label="Strumming count">
          {pattern.map((value, index) => <span key={index} className="playalong-stroke min-w-8" data-active={phase === index}>
            <strong>{value === "D" ? "↓" : value === "U" ? "↑" : value === "x" ? "×" : "·"}</strong>
            <span>{index % 2 ? "&" : index / 2 + 1}</span>
          </span>)}
        </div>
        <p className="text-sm text-[#c7bfb5]">{cached?.strumming.note ?? result.strumming.note}</p>
        <div className="flex flex-wrap gap-2">
          <button className="playalong-button" type="button" onClick={() => onLoop(first, end)}>Loop this progression</button>
          <button className="playalong-button" type="button" aria-pressed={showEdits} onClick={() => {
            setShowEdits(!showEdits); setEditing(null);
          }}>Edit chords</button>
          <button className="playalong-button" type="button" aria-pressed={compare} onClick={() => void toggleComparison()}>
            {compare ? "B · Original + chord guide" : "A · Original audio"}
          </button>
        </div>
      </> : <p className="text-sm text-[#c7bfb5]">No short loop could be verified for this recording. Open the original chords to review it.</p>}
      <details className="rounded border border-[#45403a] p-2">
        <summary className="cursor-pointer">Show full detail</summary>
        <div className="mt-2">{detail}</div>
      </details>
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
