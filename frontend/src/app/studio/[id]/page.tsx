"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, Repeat2, RefreshCw } from "lucide-react";
import { AudioEngine } from "@/engine/AudioEngine";
import { FretboardRenderer } from "@/engine/FretboardRenderer";
import { getChord, renderChordSVG, transposeChord } from "@/lib/chordDatabase";
import { transposeNotes } from "@/lib/fretboardSolver";
import { isChordWithinNextBeat } from "@/lib/chordPreview";
import { buildBundledDemo } from "@/lib/demoTrack";
import { appendEditGroup, foldEffectiveOperations, migrateLegacyEdits, projectEditsToLegacyView, readTrackEdits,
  subscribeToEditChanges } from "@/lib/editOverlay";
import type { EditOperationInput, EditResolution, TrackEditDocument } from "@/lib/editOverlay";
import { StemMixer } from "@/components/StemMixer";
import { TransportBar } from "@/components/TransportBar";
import { ChartCheck } from "@/components/ChartCheck";
import { ChordLibrary } from "@/components/ChordLibrary";
import { ChordProgression, simplifyChord, StudioSwitch } from "@/components/ChordProgression";
import { TabEditor } from "@/components/TabEditor";
import { PracticeLoop } from "@/components/PracticeLoop";
import { BeatGridEditor } from "@/components/BeatGridEditor";
import { RhythmControls } from "@/components/RhythmControls";
import { MicFeedback } from "@/components/MicFeedback";
import { EditTransfer } from "@/components/EditTransfer";
import { EditHistory } from "@/components/EditHistory";
import { BarReview } from "@/components/BarReview";
import type { RepeatReviewContext, ReviewedRepeatTarget } from "@/lib/barReview";
import { PlayAlong } from "@/components/PlayAlong";
import { NeckVisualizer } from "@/components/NeckVisualizer";
import {
  ChordEvent,
  NoteEvent,
  IngestResponse,
  JobStatusResponse,
  InstrumentMode,
  LoopRegion,
  MixerMap,
  StemKey,
  TrackAnalysis,
} from "@/types/analysis";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

const INITIAL_MIXER: MixerMap = {
  vocals: { gain: 1.0, muted: false, solo: false },
  guitar: { gain: 1.0, muted: false, solo: false },
  bass: { gain: 1.0, muted: false, solo: false },
  drums: { gain: 1.0, muted: false, solo: false },
  other: { gain: 1.0, muted: false, solo: false },
  piano: { gain: 1.0, muted: false, solo: false },
};

type Correction = Pick<ChordEvent, "symbol" | "start_sec" | "end_sec">;
type WorkspaceTab = "practice" | "playalong" | "review" | "tools" | "notes";
const WORKSPACE_TABS: { id: WorkspaceTab; label: string }[] = [
  { id: "practice", label: "Practice" },
  { id: "playalong", label: "Play Along" },
  { id: "review", label: "Advanced" },
  { id: "tools", label: "Tools" },
  { id: "notes", label: "Notes" },
];

function chordKey(chord: ChordEvent): string {
  return [chord.start_sec, chord.end_sec, chord.symbol].join(":");
}

function chordEditOperation(source: ChordEvent, correction: Correction, groupId?: string): EditOperationInput {
  return {
    type: "chord.set", groupId,
    anchor: { startSec: source.start_sec, endSec: source.end_sec, toleranceBeats: 0.5 },
    payload: { sourceSymbol: source.symbol, symbol: correction.symbol,
      startSec: correction.start_sec, endSec: correction.end_sec },
  };
}

export default function StudioPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id || "demo";
  return <StudioSession key={id} trackId={id} />;
}

function StudioSession({ trackId }: { trackId: string }) {
  const router = useRouter();

  const [analysis, setAnalysis] = useState<TrackAnalysis | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isReady, setIsReady] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [loopPassCounter, setLoopPassCounter] = useState(0);
  const [metronomeEnabled, setMetronomeEnabled] = useState(false);
  const [transposeSemitones, setTransposeSemitones] = useState(0);
  const [instrument, setInstrument] = useState<InstrumentMode>("guitar");
  const [mixer, setMixer] = useState<MixerMap>(INITIAL_MIXER);
  const [levels, setLevels] = useState<Record<StemKey, number>>({
    vocals: 0,
    guitar: 0,
    bass: 0,
    drums: 0,
    other: 0,
    piano: 0,
  });
  const [loop, setLoop] = useState<LoopRegion>({
    enabled: false,
    startSec: null,
    endSec: null,
  });

  const [simplify, setSimplify] = useState(false);
  const hasSavedCapo = useRef(false);
  const [capo, setCapo] = useState(0);
  const [manualTuning, setManualTuning] = useState("auto");
  const [leftHanded, setLeftHanded] = useState(false);
  const [handPosition, setHandPosition] = useState<number | undefined>();
  const [voicings, setVoicings] = useState<Record<string, string>>({});
  const [corrections, setCorrections] = useState<Record<string, Correction>>({});
  const [tabEdits, setTabEdits] = useState<Record<string, NoteEvent | null>>({});
  const [vocabulary, setVocabulary] = useState("standard");
  const [chartReference, setChartReference] = useState<string[]>([]);
  const [practiceChord, setPracticeChord] = useState<string | null>(null);
  const [editedIndex, setEditedIndex] = useState<number | null>(null);
  const [rhythm, setRhythm] = useState(false);
  const [snap, setSnap] = useState(true);
  const [countIn, setCountIn] = useState(false);
  const [counting, setCounting] = useState(false);
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>("practice");
  const [practiceMessage, setPracticeMessage] = useState("");
  const [reanalyzing, setReanalyzing] = useState(false);
  const [analysisJob, setAnalysisJob] = useState<string | null>(null);
  const [savedLoops, setSavedLoops] = useState<LoopRegion[]>([]);
  const [editDocument, setEditDocument] = useState<TrackEditDocument | null>(null);
  const [editResolutions, setEditResolutions] = useState<EditResolution[]>([]);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [restored, setRestored] = useState(false);
  const countRef = useRef<AbortController | null>(null);
  const sessionKey = "chord-xray:practice:" + trackId;
  const settingsKey = "chord-xray:settings:" + trackId;

  useEffect(() => {
    if (trackId === "demo") return;
    let active = true;
    const refresh = () => { void readTrackEdits(trackId).then((document) => { if (active) setEditDocument(document); }); };
    refresh();
    const unsubscribe = subscribeToEditChanges(trackId, refresh);
    return () => { active = false; unsubscribe(); };
  }, [trackId]);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<AudioEngine | null>(null);
  const rendererRef = useRef<FretboardRenderer | null>(null);

  const correctedChords = useMemo(() => analysis?.chords.map((chord) => {
    const correction = corrections[chordKey(chord)];
    return correction ? { ...chord, ...correction, confidence: 1 } : chord;
  }) ?? [], [analysis, corrections]);

  const soundingChords = useMemo(() => correctedChords.map((chord) => ({
    ...chord,
    symbol: transposeChord(chord.symbol, transposeSemitones) ?? chord.symbol,
    alternatives: chord.alternatives?.map((symbol) => transposeChord(symbol, transposeSemitones) ?? symbol),
  })), [correctedChords, transposeSemitones]);

  const transposedChords = useMemo(() => soundingChords.map((chord) => {
    const symbol = transposeChord(chord.symbol, -capo) ?? chord.symbol;
    const shapes = getChord(symbol);
    const shape = shapes.find((item) => item.shapeCode === voicings[symbol]) ?? shapes[0];
    return {
      ...chord, symbol,
      alternatives: chord.alternatives?.map((name) => transposeChord(name, -capo) ?? name),
      fingering_frets: shape?.frets ?? [-1, -1, -1, -1, -1, -1],
    };
  }), [soundingChords, capo, voicings]);

  const suggestedCapo = useMemo(() => {
    const scores = Array.from({ length: 8 }, (_, fret) => soundingChords.reduce((score, chord) => {
      const symbol = transposeChord(chord.symbol, -fret);
      return score + (symbol && getChord(symbol, "open").length ? chord.end_sec - chord.start_sec : 0);
    }, 0));
    return scores.indexOf(Math.max(...scores));
  }, [soundingChords]);

  const editedGuitar = useMemo(() => {
    if (!analysis) return [];
    const base = rhythm ? analysis.notes.guitar_rhythm ?? analysis.notes.guitar : analysis.notes.guitar;
    const prefix = (analysis.meta.vocabulary ?? "legacy") + ":" + (rhythm ? "rhythm" : "lead") + ":";
    const noteKey = (note: NoteEvent) => prefix + note.id + ":" + note.start_sec + ":" + note.midi;
    const existing = base.flatMap((note) => {
      const key = noteKey(note);
      return key in tabEdits ? tabEdits[key] ? [tabEdits[key]!] : [] : [note];
    });
    const added = Object.entries(tabEdits).flatMap(([key, note]) =>
      key.startsWith(prefix + "user-") && note ? [note] : []);
    return [...existing, ...added].sort((a, b) => a.start_sec - b.start_sec);
  }, [analysis, rhythm, tabEdits]);

  const transposedNotes = useMemo(() => {
    if (!analysis) return { guitar: [], bass: [] };
    const guitar = editedGuitar;
    const tuningName = manualTuning === "auto" ? analysis.meta.tuning ?? "standard" : manualTuning;
    return {
      guitar: transposeNotes(guitar, "guitar", transposeSemitones, capo, rhythm, tuningName, handPosition),
      bass: transposeNotes(analysis.notes.bass, "bass", transposeSemitones, 0, false,
        analysis.meta.bass_strings === 5 ? "bass5" : "bass4"),
    };
  }, [analysis, transposeSemitones, capo, rhythm, editedGuitar, manualTuning, handPosition]);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(settingsKey) ?? localStorage.getItem(sessionKey) ?? "{}");
      setPlaybackRate(saved.playbackRate ?? 1);
      setTransposeSemitones(saved.transposeSemitones ?? 0);
      setMixer({ ...INITIAL_MIXER, ...saved.mixer });
      if (saved.loop) setLoop(saved.loop);
      hasSavedCapo.current = Number.isInteger(saved.capo);
      setCapo(saved.capo ?? 0);
      setManualTuning(saved.manualTuning ?? "auto");
      setLeftHanded(saved.leftHanded ?? false);
      setHandPosition(saved.handPosition ?? undefined);
      setVoicings(saved.voicings ?? {});
      setCorrections(saved.corrections ?? {});
      setTabEdits(saved.tabEdits ?? {});
      setVocabulary(saved.vocabulary ?? "standard");
      setRhythm(saved.rhythm ?? false);
      setSnap(saved.snap ?? true);
      setCountIn(saved.countIn ?? false);
      const savedWorkspaceTab = WORKSPACE_TABS.some((tab) => tab.id === saved.workspaceTab)
        ? saved.workspaceTab as WorkspaceTab : "practice";
      setWorkspaceTab(savedWorkspaceTab);
      setSavedLoops(saved.savedLoops ?? []);
      const previewJob = new URLSearchParams(window.location.search).get("job");
      setAnalysisJob(previewJob || localStorage.getItem(sessionKey + ":analysis-job"));
    } catch {
      setPracticeMessage("Saved settings could not be loaded.");
    }
    setRestored(true);
    return () => countRef.current?.abort();
  }, [sessionKey, settingsKey]);

  useEffect(() => {
    if (!restored || !isReady) return;
    const engine = engineRef.current;
    if (!engine?.setTranspose(transposeSemitones)) {
      setTransposeSemitones(0);
      setPracticeMessage("Audio transposition is unavailable in this browser.");
      return;
    }
    engine.setPlaybackRate(playbackRate);
    engine.updateMixer(mixer);
    engine.setLoop(loop);
    try {
      localStorage.setItem(settingsKey, JSON.stringify({
        playbackRate, transposeSemitones, mixer, capo, manualTuning, leftHanded, handPosition,
        voicings, vocabulary, rhythm, snap, countIn, workspaceTab,
      }));
    } catch {
      setPracticeMessage("Settings could not be saved in this browser.");
    }
  }, [settingsKey, restored, isReady, playbackRate, transposeSemitones, mixer,
    capo, manualTuning, leftHanded, handPosition, voicings, vocabulary, rhythm, snap, countIn, workspaceTab]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || !isReady || !analysis) return;
    if (metronomeEnabled) {
      const meter = Number(analysis.meta.time_signature.split("/")[0]) === 3 ? 3 : 4;
      void engine.startMetronome(analysis.meta.bpm * playbackRate, meter);
    } else {
      engine.stopMetronome();
    }
  }, [analysis, isReady, metronomeEnabled, playbackRate]);

  // Latest state refs for 60fps requestAnimationFrame loop without re-subscribing
  const stateRef = useRef({
    analysis,
    transposedChords,
    transposedNotes,
    instrument,
    loop,
  });
  stateRef.current = { analysis, transposedChords, transposedNotes, instrument, loop };

  // 1. Fetch TrackAnalysis (or build offline demo)
  useEffect(() => {
    let cancelled = false;
    let demoStems: string[] = [];
    setLoadError(null);
    setIsReady(false);

    async function load() {
      try {
        let data: TrackAnalysis;
        if (trackId === "demo") {
          data = buildBundledDemo();
          demoStems = Object.values(data.stems);
        } else {
          const previewJob = new URLSearchParams(window.location.search).get("job");
          const analysisUrl = previewJob
            ? `${API_URL}/api/jobs/${previewJob}/preview`
            : `${API_URL}/api/tracks/${trackId}/analysis`;
          let res = await fetch(analysisUrl);
          if (!res.ok && previewJob) res = await fetch(`${API_URL}/api/tracks/${trackId}/analysis`);
          if (!res.ok) {
            throw new Error(`Track analysis not found (${res.status})`);
          }
          data = await res.json();
        }
        if (cancelled) return;
        let displayData = data;
        if (trackId !== "demo" && !new URLSearchParams(window.location.search).has("job")) {
          try {
            const document = await migrateLegacyEdits(trackId, data);
            if (cancelled) return;
            setEditDocument(document);
            const projected = projectEditsToLegacyView(document, data);
            if (projected.loop) setLoop(projected.loop);
            setSavedLoops(projected.savedLoops);
            if (document.operations.length) {
              setEditResolutions(foldEffectiveOperations(document.operations).map((operation) => ({
                opId: operation.opId, groupId: operation.groupId, status: "unresolved" as const,
                message: "Checking this time anchor against the current analysis.",
              })));
              const response = await fetch(`${API_URL}/api/tracks/${trackId}/derive`, {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ schemaVersion: 1, audioHash: trackId,
                  revision: document.revision, operations: document.operations }),
              });
              if (!response.ok) throw new Error("Saved edits could not be resolved against this analysis.");
              const derived = await response.json() as { analysis: TrackAnalysis; resolutions: EditResolution[] };
              displayData = derived.analysis;
              setEditResolutions(derived.resolutions);
              setCorrections({});
              setTabEdits({});
            } else {
              setCorrections(projected.corrections);
              setTabEdits(projected.tabEdits);
              setEditResolutions([]);
            }
          } catch (error) {
            setPracticeMessage(error instanceof Error ? error.message : "Saved edits need attention.");
          }
        }
        setAnalysis(displayData);
        if (!hasSavedCapo.current && displayData.arrangement?.progression.length) setCapo(displayData.arrangement.capo);

        const engine = new AudioEngine();
        engineRef.current = engine;
        await engine.loadStems(displayData.stems, displayData.meta.duration_sec, API_URL);
        if (cancelled) {
          engine.dispose();
          return;
        }
        setIsReady(true);
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : "Failed to load studio");
        }
      }
    }

    load();
    return () => {
      cancelled = true;
      engineRef.current?.dispose();
      engineRef.current = null;
      demoStems.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [trackId]);

  useEffect(() => {
    let canceled = false;
    let timer: number | undefined;
    const key = sessionKey + ":analysis-job";
    if (!analysisJob) return;
    setReanalyzing(true);
    async function poll() {
      try {
        const response = await fetch(`${API_URL}/api/jobs/${analysisJob}`);
        if (canceled) return;
        if (response.status === 404) {
          localStorage.removeItem(key);
          setAnalysisJob(null);
          setReanalyzing(false);
          setPracticeMessage("Analysis job expired. You can submit it again.");
          return;
        }
        if (!response.ok) throw new Error("Waiting for the analysis server…");
        const job: JobStatusResponse = await response.json();
        if (canceled) return;
        if (job.status === "completed") {
          localStorage.removeItem(key);
          window.history.replaceState(null, "", window.location.pathname);
          window.location.reload();
          return;
        }
        if (job.status === "failed") {
          localStorage.removeItem(key);
          setAnalysisJob(null);
          setReanalyzing(false);
          setPracticeMessage(job.error || "Analysis failed.");
          return;
        }
        setPracticeMessage(`${job.stage.replaceAll("_", " ")} · ${job.progress}%`);
      } catch (error) {
        if (!canceled && error instanceof Error) setPracticeMessage(error.message);
      }
      if (!canceled) timer = window.setTimeout(poll, 1500);
    }
    void poll();
    return () => { canceled = true; window.clearTimeout(timer); };
  }, [sessionKey, analysisJob]);

  async function reanalyze() {
    setReanalyzing(true);
    try {
      const response = await fetch(`${API_URL}/api/tracks/${trackId}/reanalyze?vocabulary=${vocabulary}`, { method: "POST" });
      if (!response.ok) throw new Error((await response.json()).detail || "Could not queue analysis.");
      const job: IngestResponse = await response.json();
      setAnalysisJob(job.job_id);
      try { localStorage.setItem(sessionKey + ":analysis-job", job.job_id); } catch { /* Browser storage can be disabled. */ }
    } catch (error) {
      setReanalyzing(false);
      setPracticeMessage(error instanceof Error ? error.message : "Could not queue analysis.");
    }
  }

  // 2. Initialize 60fps Canvas Renderer & ResizeObserver
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !analysis) return;

    const renderer = new FretboardRenderer(canvas);
    rendererRef.current = renderer;

    const ro = new ResizeObserver(() => {
      renderer.resize();
    });
    ro.observe(canvas);

    let rafId = 0;
    let frameCounter = 0;

    const loopFrame = () => {
      const engine = engineRef.current;
      const {
        analysis: curAnalysis,
        transposedChords: curChords,
        transposedNotes: curNotes,
        instrument: curInst,
        loop: curLoop,
      } = stateRef.current;

      let timeSec = 0;
      if (engine) {
        const sync = engine.syncFrame();
        timeSec = sync.timeSec;
        if (sync.looped) setLoopPassCounter((count) => count + 1);
        if (sync.ended) {
          setIsPlaying(false);
        }
      }

      if (curAnalysis) {
        const notes = curInst === "guitar" ? curNotes.guitar : curNotes.bass;
        renderer.render({
          currentTimeSec: timeSec,
          instrument: curInst,
          notes,
          beats: curAnalysis.beats,
          chords: curChords,
          loop: curLoop,
        });
      }

      // Throttle React UI state updates to ~20Hz to keep canvas locked at 60fps
      frameCounter++;
      if (frameCounter % 3 === 0) {
        setCurrentTimeSec(timeSec);
        if (engine) {
          setLevels(engine.getMeterLevels());
        }
      }

      rafId = requestAnimationFrame(loopFrame);
    };

    rafId = requestAnimationFrame(loopFrame);
    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [analysis]);

  const handleTogglePlay = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine || !isReady) return;
    if (countRef.current) {
      countRef.current.abort();
      return;
    }
    if (isPlaying) {
      engine.pause();
      setIsPlaying(false);
    } else {
      const controller = new AbortController();
      countRef.current = controller;
      try {
        if (countIn) {
          setCounting(true);
          if (!(await engine.countIn(analysis?.meta.bpm || 120, playbackRate, controller.signal))) return;
        }
        if (controller.signal.aborted) return;
        if (loop.enabled && loop.startSec !== null && loop.endSec !== null) {
          const time = engine.getClock().getTrackTime();
          if (time < loop.startSec || time >= loop.endSec) engine.seek(loop.startSec);
        }
        await engine.play();
        if (!controller.signal.aborted) setIsPlaying(true);
      } catch {
        setPracticeMessage("Playback could not start. Try pressing Play again.");
      } finally {
        countRef.current = null;
        if (!controller.signal.aborted || engineRef.current) setCounting(false);
      }
    }
  }, [isPlaying, isReady, countIn, analysis, playbackRate, loop]);

  const handleSeek = useCallback((sec: number) => {
    engineRef.current?.seek(sec);
    setCurrentTimeSec(sec);
  }, []);

  const handleRateChange = useCallback((rate: number) => {
    setPlaybackRate(rate);
    engineRef.current?.setPlaybackRate(rate);
  }, []);

  const handleToggleMetronome = useCallback(() => {
    const engine = engineRef.current;
    if (metronomeEnabled) {
      engine?.stopMetronome();
      setMetronomeEnabled(false);
      return;
    }
    const meter = Number(analysis?.meta.time_signature.split("/")[0]) === 3 ? 3 : 4;
    if (analysis) void engine?.startMetronome(analysis.meta.bpm * playbackRate, meter);
    setMetronomeEnabled(true);
  }, [metronomeEnabled, analysis, playbackRate]);

  const handleTempoOverride = useCallback(async (targetBpm: number) => {
    if (!analysis || trackId === "demo" || !analysis.beats.length) {
      throw new Error("A saved beat grid is needed to apply a tempo override.");
    }
    const tempoDeltaBpm = Number((targetBpm - analysis.meta.bpm).toFixed(3));
    if (Math.abs(tempoDeltaBpm) < 0.1) return;
    const document = await appendEditGroup(trackId, [{
      type: "beatGrid.set",
      anchor: { startSec: analysis.beats[0], toleranceBeats: 0.5 },
      payload: { tempoDeltaBpm },
    }]);
    const response = await fetch(`${API_URL}/api/tracks/${trackId}/derive`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ schemaVersion: 1, audioHash: trackId,
        revision: document.revision, operations: document.operations }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.detail || "The beat grid could not be rebuilt.");
    }
    const derived = await response.json() as { analysis: TrackAnalysis; resolutions: EditResolution[] };
    setAnalysis(derived.analysis);
    setCorrections({});
    setTabEdits({});
    setEditResolutions(derived.resolutions);
    setEditDocument(await readTrackEdits(trackId));
  }, [analysis, trackId]);

  const saveEditGroup = useCallback(async (operations: EditOperationInput[]) => {
    if (trackId === "demo" || !operations.length) return;
    try {
      const document = await appendEditGroup(trackId, operations);
      setEditDocument(document);
    } catch (error) {
      setPracticeMessage(error instanceof Error ? error.message : "Could not save this edit.");
    }
  }, [trackId]);

  const rebuildFromEdits = useCallback(async (document: TrackEditDocument) => {
    setEditDocument(document);
    const response = await fetch(`${API_URL}/api/tracks/${trackId}/derive`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ schemaVersion: 1, audioHash: trackId,
        revision: document.revision, operations: document.operations }),
    });
    if (!response.ok) throw new Error("Saved edits are kept, but the edited analysis could not be rebuilt.");
    const derived = await response.json() as { analysis: TrackAnalysis; resolutions: EditResolution[] };
    setAnalysis(derived.analysis);
    setCorrections({});
    setTabEdits({});
    setEditResolutions(derived.resolutions);
    const projected = projectEditsToLegacyView(document, derived.analysis);
    if (projected.loop) setLoop(projected.loop);
    setSavedLoops(projected.savedLoops);
  }, [trackId]);

  const handleHistoryAction = useCallback(async (type: "history.undo" | "history.redo", targetId: string) => {
    if (!editDocument || historyBusy) return;
    setHistoryBusy(true);
    try {
      const payload = type === "history.undo" ? { targetGroupId: targetId } : { targetUndoOpId: targetId };
      const next = await appendEditGroup(trackId, [{ type, payload }], { expectedRevision: editDocument.revision });
      await rebuildFromEdits(next);
      setPracticeMessage(type === "history.undo" ? "Edit undone." : "Edit redone.");
    } catch (error) {
      setPracticeMessage(error instanceof Error ? error.message : "Edit history could not be updated.");
      void readTrackEdits(trackId).then(setEditDocument);
    } finally {
      setHistoryBusy(false);
    }
  }, [editDocument, historyBusy, trackId, rebuildFromEdits]);

  const applyChordChoice = useCallback(async (eventIndex: number, displayedSymbol: string) => {
    if (!analysis || trackId === "demo") return;
    const original = analysis.chords[eventIndex];
    const symbol = transposeChord(displayedSymbol, capo - transposeSemitones);
    if (!original || !symbol) return;
    setHistoryBusy(true);
    try {
      const document = await appendEditGroup(trackId, [chordEditOperation(original, {
        symbol, start_sec: original.start_sec, end_sec: original.end_sec,
      })]);
      await rebuildFromEdits(document);
      setPracticeMessage(`Bar chord changed to ${displayedSymbol}.`);
    } catch (error) {
      setPracticeMessage(error instanceof Error ? error.message : "Could not save this chord choice.");
    } finally {
      setHistoryBusy(false);
    }
  }, [analysis, trackId, capo, transposeSemitones, rebuildFromEdits]);

  const applyRepeatChordChoice = useCallback(async (eventIndex: number, displayedSymbol: string,
    context: RepeatReviewContext, targets: ReviewedRepeatTarget[]) => {
    if (!analysis || trackId === "demo" || !targets.length) return;
    const original = analysis.chords[eventIndex];
    const symbol = transposeChord(displayedSymbol, capo - transposeSemitones);
    if (!original || !symbol) return;
    setHistoryBusy(true);
    try {
      const document = await appendEditGroup(trackId, [{
        type: "chord.repeatSet",
        anchor: { startSec: targets[0].startSec, endSec: targets[0].endSec, toleranceBeats: 0.5 },
        payload: { signature: context.signature, slot: context.slot, sourceSymbol: original.symbol, symbol,
          targets: targets.map(({ startSec, endSec }) => ({ startSec, endSec })) },
      }]);
      await rebuildFromEdits(document);
      setPracticeMessage(`Applied ${displayedSymbol} to ${targets.length} reviewed bar(s).`);
    } catch (error) {
      setPracticeMessage(error instanceof Error ? error.message : "Could not apply this chord to the reviewed repeats.");
    } finally {
      setHistoryBusy(false);
    }
  }, [analysis, trackId, capo, transposeSemitones, rebuildFromEdits]);

  const handleMixerChange = useCallback((next: MixerMap) => {
    setMixer(next);
    engineRef.current?.updateMixer(next);
  }, []);

  const updateLoop = useCallback((next: LoopRegion) => {
    setLoop(next);
    engineRef.current?.setLoop(next);
    if (next.startSec !== null && next.endSec !== null && next.endSec > next.startSec) {
      void saveEditGroup([{ type: "loop.set", anchor: { startSec: next.startSec, endSec: next.endSec },
        payload: { startSec: next.startSec, endSec: next.endSec, enabled: next.enabled } }]);
    } else if (!next.enabled && loop.startSec !== null && loop.endSec !== null) {
      void saveEditGroup([{ type: "loop.set", anchor: { startSec: loop.startSec, endSec: loop.endSec },
        payload: { clear: true, enabled: false } }]);
    }
  }, [saveEditGroup, loop.startSec, loop.endSec]);

  const startGuidedPractice = useCallback((rate: number) => {
    if (loop.startSec === null || loop.endSec === null || loop.endSec <= loop.startSec) return;
    handleRateChange(rate);
    updateLoop({ ...loop, enabled: true });
    handleSeek(loop.startSec);
    if (!isPlaying) void handleTogglePlay();
  }, [loop, handleRateChange, updateLoop, handleSeek, isPlaying, handleTogglePlay]);

  const snapTime = useCallback((time: number) => {
    if (!snap || !analysis?.beats.length) return Number(time.toFixed(2));
    return analysis.beats.reduce((nearest, beat) =>
      Math.abs(beat - time) < Math.abs(nearest - time) ? beat : nearest, 0);
  }, [snap, analysis]);

  const handleSetLoopA = useCallback(() => {
    const start = snapTime(currentTimeSec);
    const end = loop.endSec !== null && loop.endSec > start ? loop.endSec : null;
    updateLoop({ enabled: Boolean(end !== null && loop.enabled), startSec: start, endSec: end });
  }, [currentTimeSec, loop.endSec, loop.enabled, updateLoop, snapTime]);

  const handleSetLoopB = useCallback(() => {
    const end = snapTime(currentTimeSec);
    if (end <= 0) return;
    const start = loop.startSec !== null && loop.startSec < end ? loop.startSec : 0;
    updateLoop({ enabled: true, startSec: start, endSec: end });
  }, [currentTimeSec, loop.startSec, updateLoop, snapTime]);

  // Keyboard shortcuts: Space (Play/Pause), A/B (Loop points), L (Toggle Loop)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select, button, summary, [contenteditable]")) return;
      if (e.code === "Space") {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key.toLowerCase() === "a") {
        handleSetLoopA();
      } else if (e.key.toLowerCase() === "b") {
        handleSetLoopB();
      } else if (e.key.toLowerCase() === "l") {
        if (loop.startSec !== null && loop.endSec !== null) {
          updateLoop({ ...loop, enabled: !loop.enabled });
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleTogglePlay, handleSetLoopA, handleSetLoopB, loop, updateLoop]);

  const activeChord = useMemo(() => {
    return (
      transposedChords.find(
        (c) => currentTimeSec >= c.start_sec && currentTimeSec < c.end_sec
      ) || null
    );
  }, [transposedChords, currentTimeSec]);

  const currentDiagram = useMemo(() => {
    if (!activeChord && !practiceChord) return null;
    if (!simplify && !practiceChord) return activeChord;
    const base = practiceChord ? transposeChord(practiceChord, -capo) ?? practiceChord : activeChord!.symbol;
    const symbol = simplify && !practiceChord ? simplifyChord(base) : base;
    const shapes = getChord(symbol);
    const shape = shapes.find((item) => item.shapeCode === voicings[symbol]) ?? shapes[0];
    return shape ? {
      start_sec: activeChord?.start_sec ?? 0, end_sec: activeChord?.end_sec ?? 0,
      confidence: activeChord?.confidence ?? 0, symbol, fingering_frets: shape.frets,
    } : activeChord;
  }, [activeChord, simplify, voicings, practiceChord, capo]);
  const activeIndex = activeChord ? transposedChords.indexOf(activeChord) : -1;
  const nextChord = transposedChords.find((chord) => chord.start_sec > currentTimeSec);
  const nextChordPreview = nextChord && analysis &&
    isChordWithinNextBeat(currentTimeSec, nextChord.start_sec, analysis.meta.bpm) ? nextChord : null;
  const nextChordShape = nextChordPreview ? (getChord(nextChordPreview.symbol).find((shape) =>
    shape.frets.every((fret, index) => fret === nextChordPreview.fingering_frets[index])) ??
    getChord(nextChordPreview.symbol)[0]) : undefined;
  const currentBarIndex = analysis?.bar_boundaries?.length
    ? Math.max(0, analysis.bar_boundaries.findLastIndex((edge) => edge <= currentTimeSec)) : 0;
  const currentBeatIndex = analysis?.beats?.length
    ? Math.max(0, analysis.beats.findLastIndex((beat) => beat <= currentTimeSec + 0.02)) : 0;
  const barFirstBeatIndex = analysis?.bar_boundaries?.[currentBarIndex] ?? 0;
  const beatsInBarBefore = analysis?.beats?.filter((beat) => beat < barFirstBeatIndex - 0.02).length ?? 0;
  const beatInBar = currentBeatIndex - beatsInBarBefore + 1;
  const sectionIndex = analysis?.arrangement?.section_ranges?.findIndex(([start, end]) =>
    currentBarIndex >= start && currentBarIndex < end) ?? -1;
  const currentSection = sectionIndex >= 0 ? analysis?.arrangement?.sections[sectionIndex]?.name : undefined;
  const strumSlots = analysis?.arrangement?.strumming.pattern.trim().split(/\s+/) ?? [];
  const barStartSec = analysis?.bar_boundaries?.[currentBarIndex] ?? 0;
  const barEndSec = analysis?.bar_boundaries?.[currentBarIndex + 1] ?? barStartSec;
  const activeStrumSlot = barEndSec > barStartSec
    ? Math.min(strumSlots.length - 1, Math.floor((currentTimeSec - barStartSec) /
      (barEndSec - barStartSec) * strumSlots.length)) : -1;
  const editedChord = editedIndex === null ? undefined : correctedChords[editedIndex];

  const activeNotes = useMemo(() => {
    const list = instrument === "guitar" ? transposedNotes.guitar : transposedNotes.bass;
    return list.filter(
      (n) => currentTimeSec >= n.start_sec && currentTimeSec <= n.end_sec
    );
  }, [transposedNotes, instrument, currentTimeSec]);
  const referenceCents = analysis?.meta.reference_cents;
  const halfStepDownSupported = typeof referenceCents === "number" && referenceCents <= -35 &&
    analysis?.meta.tuning_hint?.toLowerCase().includes("half-step-down") === true;

  const changeTranspose = (value: number) => {
    if (!isReady || !engineRef.current?.setTranspose(value)) {
      setPracticeMessage("Audio transposition is unavailable until the stems and pitch processor load.");
      return;
    }
    setPracticeMessage("");
    setTransposeSemitones(value);
  };

  if (loadError) {
    return (
      <main className="min-h-screen bg-[#141312] text-[#EAE5DC] flex flex-col items-center justify-center p-6 gap-4">
        <div className="bg-[#1C1A18] border border-[#C26D53] rounded-sm p-6 max-w-md w-full flex flex-col gap-3">
          <h1 className="text-base font-semibold text-[#C26D53]">Studio Load Error</h1>
          <p className="text-xs text-[#968E84]">{loadError}</p>
          <button
            type="button"
            onClick={() => router.push("/")}
            className="px-4 py-2 bg-[#141312] border border-[#2E2B27] text-xs font-semibold rounded-sm hover:border-[#D4845A] cursor-pointer"
          >
            RETURN TO TAPE DECK
          </button>
        </div>
      </main>
    );
  }

  return (
    <main className="studio-page min-h-screen bg-[#141312] text-[#EAE5DC] flex flex-col">
      {/* Studio Top Bar */}
      <header className="border-b border-[#2E2B27] bg-[#1C1A18] px-4 py-3 flex flex-wrap items-center justify-between gap-2 sm:gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => router.push("/")}
            className="p-1.5 bg-[#141312] border border-[#2E2B27] rounded-sm text-[#968E84] hover:text-[#EAE5DC] cursor-pointer"
            title="Back to Track Loader" aria-label="Back to track loader"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-sm font-semibold text-[#EAE5DC] truncate">
              {analysis ? analysis.meta.title : "Loading session..."}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-3 font-mono-tabular text-[11px] text-[#968E84] shrink-0">
          {analysis && (
            <>
              <span>{analysis.meta.time_signature}</span>
              <span className="text-[#2E2B27]">|</span>
              <span>{analysis.meta.sample_rate} Hz</span>
              <span className="text-[#2E2B27]">|</span>
              <span className={isReady ? "text-[#7A9A7E]" : "text-[#D4845A]"}>
                {isReady ? "SYNC LOCKED" : "BUFFERING STEMS..."}
              </span>
            </>
          )}
        </div>
      </header>

      {analysis && <div className="studio-transport-wrap sticky top-0 z-40 w-full border-b border-[#45403a] bg-[#141312]/95 px-3 py-2 backdrop-blur sm:px-5">
        <div className="mx-auto w-full max-w-7xl">
          <TransportBar
            isPlaying={isPlaying} currentTimeSec={currentTimeSec} durationSec={analysis.meta.duration_sec}
            playbackRate={playbackRate} loop={loop}
            onTogglePlay={handleTogglePlay} onSeek={handleSeek} onRateChange={handleRateChange}
            onSetLoopA={handleSetLoopA} onSetLoopB={handleSetLoopB}
            onLoopStartChange={(time) => {
              const startSec = snapTime(time);
              if (loop.endSec === null || startSec < loop.endSec) updateLoop({ ...loop, startSec });
            }}
            onLoopEndChange={(time) => {
              const endSec = snapTime(time);
              if (loop.startSec === null || endSec > loop.startSec) updateLoop({ ...loop, endSec });
            }}
            onToggleLoop={() => updateLoop({ ...loop, enabled: !loop.enabled })}
            onClearLoop={() => updateLoop({ enabled: false, startSec: null, endSec: null })}
            positionLabel={`Bar ${currentBarIndex + 1} · beat ${beatInBar}${currentSection ? ` · ${currentSection}` : ""}`}
            currentChord={currentDiagram?.symbol ?? "No chord"} nextChord={nextChord?.symbol}
            countIn={countIn} onCountInChange={setCountIn}
          />
        </div>
      </div>}
      {practiceMessage && <p role="status" className="studio-toast">
        <span>{practiceMessage}</span>
        <button type="button" className="ml-3 underline" aria-label="Dismiss message" onClick={() => setPracticeMessage("")}>Dismiss</button>
      </p>}
      {!analysis && <div className="mx-auto mt-8 w-full max-w-3xl space-y-3 px-4" role="status" aria-live="polite">
        <p className="text-sm text-[#968E84]">Loading the cached song analysis…</p>
        <div className="studio-loading-skeleton w-2/3" /><div className="studio-loading-skeleton w-full" />
      </div>}

      {/* Main Studio Workspace */}
      <div className="max-w-7xl w-full mx-auto min-w-0 px-3 py-4 sm:px-5 flex flex-col gap-4 flex-1">
        <nav hidden={!analysis} className="studio-tab-nav" role="tablist" aria-label="Studio workspace"
          onKeyDown={(event) => {
            const index = WORKSPACE_TABS.findIndex((tab) => tab.id === workspaceTab);
            const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
            const nextIndex = event.key === "Home" ? 0 : event.key === "End" ? WORKSPACE_TABS.length - 1
              : delta ? (index + delta + WORKSPACE_TABS.length) % WORKSPACE_TABS.length : -1;
            if (nextIndex >= 0) {
              event.preventDefault();
              const nextTab = WORKSPACE_TABS[nextIndex].id;
              setWorkspaceTab(nextTab);
              document.getElementById(`studio-tab-${nextTab}`)?.focus();
            }
          }}>
          {WORKSPACE_TABS.map((tab) => <button key={tab.id} id={`studio-tab-${tab.id}`} type="button" role="tab"
            aria-selected={workspaceTab === tab.id} aria-controls={`studio-panel-${tab.id}`} tabIndex={workspaceTab === tab.id ? 0 : -1}
            className="studio-tab" onClick={() => setWorkspaceTab(tab.id)}>{tab.label}</button>)}
        </nav>

        <section hidden={workspaceTab !== "tools"} id="studio-panel-tools" role="tabpanel" aria-labelledby="studio-tab-tools"
          className="studio-panel studio-toolbar space-y-4" aria-label="Studio tools">
        <fieldset className="flex flex-wrap items-center gap-3 rounded-xl border border-[#45403a] p-3 text-sm">
          <legend className="px-2 font-semibold">Part and instrument</legend>
          <div className="flex items-center border border-[#655b51] rounded-md overflow-hidden" role="group" aria-label="Instrument notes">
            {(["guitar", "bass"] as const).map((mode) => <button key={mode} type="button" className="px-3"
              aria-pressed={instrument === mode} onClick={() => setInstrument(mode)}>{mode === "guitar" ? "Guitar" : "Bass"}</button>)}
          </div>
          {instrument === "guitar" && analysis?.notes.guitar_rhythm && <label className="flex items-center gap-2">Guitar part
            <select className="min-h-11 rounded bg-[#141312] px-2" value={rhythm ? "rhythm" : "lead"}
              onChange={(event) => setRhythm(event.target.value === "rhythm")}>
              <option value="lead">Lead</option><option value="rhythm">Rhythm</option>
            </select>
          </label>}
        </fieldset>
        <fieldset className="flex flex-wrap items-center gap-3 rounded-xl border border-[#45403a] p-3 text-sm">
          <legend className="px-2 font-semibold">Tuning and hand position</legend>
          <StudioSwitch checked={leftHanded} onChange={setLeftHanded} title="Mirror chord diagrams for left-handed playing">
            Left-handed diagrams
          </StudioSwitch>
          <button type="button" className="inline-flex min-h-10 items-center gap-2 rounded border border-[#655b51] px-2 disabled:opacity-40"
            title="Loop the current chord" disabled={!activeChord} onClick={() => {
              if (!activeChord) return;
              handleSeek(activeChord.start_sec);
              updateLoop({ startSec: activeChord.start_sec, endSec: activeChord.end_sec, enabled: true });
            }}><Repeat2 size={16} aria-hidden="true" /> Loop chord</button>
          <StudioSwitch checked={snap} onChange={setSnap} title="Snap loop points to beats">Snap to beats</StudioSwitch>
          {counting && <span role="status">Counting in. Press Play to cancel.</span>}
          {analysis && <>
            <label className="flex items-center gap-2">Guitar tuning
              <select className="ml-2 rounded border border-[#45403A] bg-[#141312] p-2" value={manualTuning}
                title="Choose the tuning used to map tab notes to strings and frets"
                onChange={(event) => setManualTuning(event.target.value)}>
                <option value="auto">Auto ({analysis.meta.tuning ?? "standard"})</option>
                <option value="standard">Standard E A D G B E</option>
                <option value="half_step_down">Half-step down</option>
                <option value="drop_d">Drop D</option>
                <option value="dadgad">DADGAD</option>
              </select>
            </label>
            <label className="flex items-center gap-2" title="Limit tablature positions to a nearby fretting-hand window">Hand position
              <select className="ml-2 rounded border border-[#45403A] bg-[#141312] p-2"
                value={handPosition ?? "auto"}
                onChange={(event) => setHandPosition(event.target.value === "auto" ? undefined : Number(event.target.value))}>
                <option value="auto">Auto</option><option value="1">1st position</option><option value="5">5th position</option>
                <option value="9">9th position</option><option value="12">12th position</option>
              </select>
            </label>
            {referenceCents != null && <span title="Estimated tuning offset within a semitone; small offsets are normal.">
              Reference pitch: about {Math.abs(Math.round(referenceCents))} cents {referenceCents > 0 ? "sharp" : referenceCents < 0 ? "flat" : "from standard"} (normal).</span>}
            {halfStepDownSupported && <span className="flex flex-wrap items-center gap-2">
              Possible half-step-down tuning; check the chart against your instrument.
              <button type="button" className="underline" onClick={() => setManualTuning("half_step_down")}>Re-map tabs for half-step down</button>
            </span>}
            {analysis.meta.tuning_hint && !analysis.meta.tuning_hint.toLowerCase().includes("half-step-down") &&
              <span>{analysis.meta.tuning_hint}; check the chart against your instrument.</span>}
            {analysis.meta.bass_strings === 5 && <span>Bass tuning estimate: 5 strings.</span>}
          </>}
        </fieldset>
          {trackId !== "demo" && analysis && (
            <details className="studio-analysis-menu basis-full rounded-xl border border-[#45403a] p-3">
            <summary className="min-h-11 cursor-pointer py-2 font-semibold">Analysis settings</summary>
            <div className="mt-2 flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2" title="Sets the chord decoder choices for the next reanalysis">Chord vocabulary
              <select className="rounded bg-[#141312] p-2" value={vocabulary} onChange={(event) => setVocabulary(event.target.value)}
                title="Applies when you run Reanalyze track">
                <option value="basic">Basic</option><option value="standard">Standard</option><option value="full">Full</option>
              </select>
            </label>
            <button type="button" className="inline-flex min-h-10 items-center gap-2 rounded border border-[#655b51] px-2 disabled:opacity-40"
              title="Run track analysis again" disabled={reanalyzing} onClick={() => {
                if (window.confirm("Reanalyze this track? Changes to detected chords may affect saved corrections.")) void reanalyze();
              }}>
              {reanalyzing ? "Analyzing…" : analysis.notes.guitar_rhythm ? "Reanalyze track" : "Analyze rhythm guitar"}
            </button>
            {reanalyzing && <span role="status" aria-live="polite">Reanalysis is running; the current chart stays available until it finishes.</span>}
            </div>
            </details>
          )}
          {loop.startSec !== null && loop.endSec !== null && (
            <button type="button" className="min-h-11 rounded border border-[#45403A] px-3"
              onClick={() => {
                if (savedLoops.some((item) => item.startSec === loop.startSec && item.endSec === loop.endSec)) return;
                const saved = { ...loop, enabled: true };
                setSavedLoops((previous) => [...previous, saved]);
                void saveEditGroup([{ type: "loop.set", anchor: { startSec: loop.startSec!, endSec: loop.endSec! },
                  payload: { startSec: loop.startSec, endSec: loop.endSec, enabled: true, saved: true,
                    label: `Saved loop ${savedLoops.length + 1}` } }]);
              }}>Save loop</button>
          )}
          {savedLoops.length > 0 && (
            <ul aria-label="Saved loops" className="flex basis-full flex-wrap gap-2">
              {savedLoops.map((item, index) => (
                <li key={item.startSec + ":" + item.endSec} className="flex rounded border border-[#45403A]">
                  <button type="button" className="min-h-11 px-3" onClick={() => {
                    updateLoop(item);
                    handleSeek(item.startSec!);
                  }}>{item.startSec?.toFixed(2)}–{item.endSec?.toFixed(2)} s</button>
                  <button type="button" className="min-h-11 px-3" aria-label={`Remove saved loop ${index + 1}`}
                    onClick={() => {
                      setSavedLoops((previous) => previous.filter((_, i) => i !== index));
                      if (item.startSec !== null && item.endSec !== null) void saveEditGroup([{ type: "loop.set",
                        anchor: { startSec: item.startSec, endSec: item.endSec },
                        payload: { startSec: item.startSec, endSec: item.endSec, enabled: false, saved: false } }]);
                    }}>×</button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {analysis && (() => {
          const detail = (<ChordProgression
            chords={transposedChords}
            soundingChords={soundingChords}
            beats={analysis.beats} boundaries={analysis.bar_boundaries} meter={analysis.meta.time_signature}
            bpm={analysis.meta.bpm}
            activeIndex={activeIndex}
            playing={isPlaying}
            capo={capo}
            suggestedCapo={suggestedCapo}
            transpose={transposeSemitones}
            simplify={simplify}
            onSimplify={(easy) => {
              setSimplify(easy);
              if (easy) setCapo(suggestedCapo);
            }}
            onCapo={setCapo}
            onTranspose={changeTranspose}
            onSeek={(index) => { setPracticeChord(null); handleSeek(transposedChords[index].start_sec); }}
            onEdit={(index) => { setEditedIndex(index); setWorkspaceTab("review"); }}
            onAlternative={(index, symbol) => void applyChordChoice(index, symbol)}
          />);
          const practice = <PracticeLoop trackId={trackId} chords={soundingChords} bpm={analysis.meta.bpm}
            meter={analysis.meta.time_signature} beats={analysis.beats} duration={analysis.meta.duration_sec}
            keyEstimate={analysis.meta.key} chromaKey={analysis.meta.chroma_key}
            chordKey={analysis.meta.chord_key} keySource={analysis.meta.key_source} editResolutions={editResolutions}
            arrangement={analysis.arrangement} boundaries={analysis.bar_boundaries}
            transpose={transposeSemitones} capo={capo} leftHanded={leftHanded} time={currentTimeSec} playing={isPlaying}
            loop={loop} playbackRate={playbackRate} loopPassCounter={loopPassCounter}
            metronomeEnabled={metronomeEnabled} onToggleMetronome={handleToggleMetronome}
            onStartGuidedPractice={startGuidedPractice} onPlaybackRate={handleRateChange}
            detail={detail} onCapo={setCapo} onTranspose={changeTranspose}
            onPreviewChord={setPracticeChord} onSeek={(time, chord) => { setPracticeChord(chord ?? null); handleSeek(time); }}
            onLoop={(startSec, endSec) => {
              handleSeek(startSec);
              updateLoop({ startSec, endSec, enabled: true });
            }} />;
          return <>
            <div id="studio-panel-practice" role="tabpanel" aria-labelledby="studio-tab-practice"
              hidden={workspaceTab !== "practice"} className="space-y-4">
              <section className="now-playing-card studio-panel" aria-label="Now playing">
                <div className="min-w-0">
                  <p className="eyebrow">Now playing</p>
                  <h2 className="now-playing-chord">{currentDiagram?.symbol ?? "No chord"}</h2>
                  {capo > 0 && activeChord && <p>Shape at capo {capo} · Sounds {activeChord.symbol}</p>}
                  <p className="text-sm">Next: <strong>{nextChord?.symbol ?? "—"}</strong>
                    {nextChord && <> · {Math.max(0, analysis.beats.filter((beat) => beat > currentTimeSec && beat < nextChord.start_sec).length)} beats to change</>}</p>
                </div>
                {currentDiagram && (() => {
                  const shape = getChord(currentDiagram.symbol).find((candidate) =>
                    candidate.frets.every((fret, index) => fret === currentDiagram.fingering_frets[index])) ??
                    getChord(currentDiagram.symbol)[0];
                  return shape ? <div className="now-playing-diagram" aria-label={`${currentDiagram.symbol} chord diagram`}
                    dangerouslySetInnerHTML={{ __html: renderChordSVG(shape, { accentColor: "#d9d0c5", leftHanded }) }} /> : null;
                })()}
                <div className="now-playing-strum" aria-label="Current strumming beat">
                  {strumSlots.map((slot, index) => <span key={index} data-active={index === activeStrumSlot}>
                    <strong>{slot === "D" ? "↓" : slot === "U" ? "↑" : slot === "x" ? "×" : "·"}</strong>
                    <small>{index % 2 ? "&" : index / 2 + 1}</small>
                  </span>)}
                </div>
              </section>
              {practice}
            </div>
            <div id="studio-panel-playalong" role="tabpanel" aria-labelledby="studio-tab-playalong"
              hidden={workspaceTab !== "playalong"}>
              <PlayAlong key={trackId} trackId={trackId} title={analysis.meta.title}
                duration={analysis.meta.duration_sec} chords={transposedChords} activeIndex={activeIndex}
                midiChords={soundingChords} midiNotes={transposedNotes.guitar} midiBpm={analysis.meta.bpm}
                meter={analysis.meta.time_signature} barBoundaries={analysis.bar_boundaries}
                time={currentTimeSec} playing={isPlaying} bpm={analysis.meta.bpm * playbackRate}
                capo={capo} simplify={simplify} leftHanded={leftHanded} onSeek={handleSeek}
                onViewChange={() => setPracticeChord(null)} workspaceMode="lyrics" practice={null} grid={null} />
            </div>
            <div id="studio-panel-review" role="tabpanel" aria-labelledby="studio-tab-review"
              hidden={workspaceTab !== "review"} className="space-y-4">
              <details className="studio-panel">
              <summary className="min-h-11 cursor-pointer py-2 font-semibold">Advanced review and edits</summary>
              <div className="space-y-4">
              {detail}
              {editedChord && editedIndex !== null && (
                <form key={editedIndex + ":" + editedChord.symbol + ":" + editedChord.start_sec}
                  className="flex flex-wrap items-end gap-2 rounded border border-[#2E2B27] p-3 text-sm"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const data = new FormData(event.currentTarget);
                    const raw = String(data.get("symbol")).trim();
                    const symbol = raw.toUpperCase() === "N.C." ? "N.C." : transposeChord(raw, 0);
                    const start_sec = Number(data.get("start"));
                    const end_sec = Number(data.get("end"));
                    const original = analysis?.chords[editedIndex];
                    if (!original || !symbol || start_sec >= end_sec) {
                      setPracticeMessage("Enter a supported chord or N.C. and place the end after the start.");
                      return;
                    }
                    const next = { ...corrections };
                    const correction = { symbol, start_sec, end_sec };
                    next[chordKey(original)] = correction;
                    const groupId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
                    const operations: EditOperationInput[] = [];
                    const before = correctedChords[editedIndex - 1];
                    const after = correctedChords[editedIndex + 1];
                    const sourceBefore = analysis?.chords[editedIndex - 1];
                    const sourceAfter = analysis?.chords[editedIndex + 1];
                    if (before && sourceBefore && start_sec < before.end_sec) {
                      const adjacent = { ...before, end_sec: start_sec };
                      next[chordKey(sourceBefore)] = adjacent;
                      operations.push(chordEditOperation(sourceBefore, adjacent, groupId));
                    }
                    if (after && sourceAfter && end_sec > after.start_sec) {
                      const adjacent = { ...after, start_sec: end_sec };
                      next[chordKey(sourceAfter)] = adjacent;
                      operations.push(chordEditOperation(sourceAfter, adjacent, groupId));
                    }
                    operations.push(chordEditOperation(original, correction, groupId));
                    setCorrections(next);
                    void saveEditGroup(operations);
                    setPracticeMessage("");
                    setEditedIndex(null);
                  }}>
                  <label>Original key chord <input name="symbol" required className="w-24 rounded bg-[#1C1A18] p-2" autoFocus
                    defaultValue={editedChord.symbol} /></label>
                  <label>Start (s) <input name="start" type="number" required step="any" min={correctedChords[editedIndex - 1] ? correctedChords[editedIndex - 1].start_sec + 0.01 : 0}
                    max={editedChord.end_sec} defaultValue={editedChord.start_sec} className="w-24 rounded bg-[#1C1A18] p-2" /></label>
                  <label>End (s) <input name="end" type="number" required step="any" min={editedChord.start_sec}
                    max={correctedChords[editedIndex + 1] ? correctedChords[editedIndex + 1].end_sec - 0.01 : analysis?.meta.duration_sec}
                    defaultValue={editedChord.end_sec} className="w-24 rounded bg-[#1C1A18] p-2" /></label>
                  <button className="min-h-11 rounded border border-[#45403A] px-3">Save chord</button>
                  <button type="button" className="min-h-11 px-3" onClick={() => setEditedIndex(null)}>Close</button>
                </form>
              )}
              {trackId !== "demo" && <BarReview analysis={analysis} displayChords={transposedChords}
                document={editDocument} resolutions={editResolutions} chartReference={chartReference} busy={historyBusy}
                onSelectAlternative={(index, symbol) => void applyChordChoice(index, symbol)}
                onApplyRepeats={(index, symbol, context, targets) =>
                  void applyRepeatChordChoice(index, symbol, context, targets)}
                onRevert={(groupId) => void handleHistoryAction("history.undo", groupId)} />}
              {trackId !== "demo" && editDocument && <EditHistory document={editDocument} busy={historyBusy}
                onUndo={(groupId) => void handleHistoryAction("history.undo", groupId)}
                onRedo={(undoOpId) => void handleHistoryAction("history.redo", undoOpId)} />}
              {trackId !== "demo" && <EditTransfer trackId={trackId} document={editDocument}
                resolutions={editResolutions} onImported={async (document) => {
                  try { await rebuildFromEdits(document); }
                  catch (error) { setPracticeMessage(error instanceof Error ? error.message : "Imported edits are saved; rebuild failed."); }
                }} />}
              <ChartCheck key={trackId} title={analysis.meta.title} chords={analysis.chords} onSeek={handleSeek}
                onReferenceChange={(symbols) => setChartReference(symbols.map((symbol) =>
                  transposeChord(symbol, transposeSemitones - capo) ?? symbol))}
                onUseChartChord={(index, symbol) => {
                  const displayed = transposeChord(symbol, transposeSemitones - capo);
                  if (displayed) void applyChordChoice(index, displayed);
                }} />
              </div>
              </details>
            </div>
            <div hidden={workspaceTab !== "tools"} className="space-y-4">
              <RhythmControls trackId={trackId} analysis={analysis} playbackRate={playbackRate}
                metronomeEnabled={metronomeEnabled} onToggleMetronome={handleToggleMetronome}
                onApplyTempo={handleTempoOverride} />
              <MicFeedback key={trackId} analysis={analysis} chords={soundingChords}
                expectedNotes={transposedNotes.guitar} time={currentTimeSec} playing={isPlaying} />
              {trackId !== "demo" && <details className="studio-panel">
                <summary className="min-h-11 cursor-pointer py-2 font-semibold">Advanced beat grid editor</summary>
                <BeatGridEditor trackId={trackId} analysis={analysis}
                onSaved={(updated, resolutions) => {
                  setAnalysis(updated); setCorrections({}); setTabEdits({});
                  setEditResolutions(resolutions as EditResolution[]); void readTrackEdits(trackId).then(setEditDocument);
                }} />
              </details>}
            </div>
          </>;
        })()}

        <div id="studio-panel-notes" role="tabpanel" aria-labelledby="studio-tab-notes"
          hidden={workspaceTab !== "notes"} className="space-y-4">
        <section className="bg-[#1C1A18] border border-[#2E2B27] rounded-sm p-2 flex flex-col gap-2">
          <div className="flex items-center justify-between px-2 pt-1">
            <span className="text-sm font-semibold tracking-wide">Scrolling fretboard · {instrument}</span>
            <details className="studio-help">
              <summary aria-label="Keyboard shortcuts" title="Keyboard shortcuts">?</summary>
              <div className="studio-popover"><p><kbd>Space</kbd> Play / pause</p>
                <p><kbd>A</kbd> Loop start · <kbd>B</kbd> Loop end</p><p><kbd>L</kbd> Toggle loop</p></div>
            </details>
          </div>
          <div className="w-full h-[144px] sm:h-[160px] border border-[#2E2B27] rounded-sm overflow-hidden">
            <canvas ref={canvasRef} className="w-full h-full block" />
          </div>
        </section>
        <NeckVisualizer instrument={instrument} activeChord={currentDiagram} capo={capo} leftHanded={leftHanded}
          activeNotes={activeNotes}
          onVoicing={(symbol, shapeCode) => setVoicings((prior) => ({ ...prior, [symbol]: shapeCode }))}
          onEdit={activeIndex < 0 ? undefined : () => { setEditedIndex(activeIndex); setWorkspaceTab("review"); }} />
        {analysis && instrument === "guitar" && <TabEditor notes={editedGuitar} time={currentTimeSec}
          duration={analysis.meta.duration_sec} beats={analysis.beats} bars={analysis.bar_boundaries}
          meter={analysis.meta.time_signature} onSave={(source, note) => {
            const prefix = (analysis.meta.vocabulary ?? "legacy") + ":" + (rhythm ? "rhythm" : "lead") + ":";
            const base = rhythm ? analysis.notes.guitar_rhythm ?? analysis.notes.guitar : analysis.notes.guitar;
            const original = base.find((item) => item.id === source.id);
            const key = prefix + source.id + (original ? ":" + original.start_sec + ":" + original.midi : "");
            setTabEdits((prior) => ({ ...prior, [key]: note }));
            void saveEditGroup([{ type: "tab.set", anchor: { startSec: original?.start_sec ?? source.start_sec,
              endSec: original?.end_sec ?? source.end_sec, toleranceBeats: 0.5 }, payload: {
              instrument: rhythm && analysis.notes.guitar_rhythm ? "guitar_rhythm" : "guitar", sourceId: original?.id,
              sourceMidi: original?.midi, rhythm, vocabulary: analysis.meta.vocabulary ?? "legacy", note,
              action: original ? note ? "replace" : "delete" : "add",
            } }]);
          }} />}
        <ChordLibrary shape={currentDiagram?.symbol} selected={currentDiagram ? voicings[currentDiagram.symbol] : undefined}
          leftHanded={leftHanded}
          onSelect={(symbol, shapeCode) => setVoicings((previous) => ({ ...previous, [symbol]: shapeCode }))} />

        {/* Stem Console */}
        <details className="rounded border border-[#2E2B27] bg-[#1C1A18] p-3">
          <summary className="min-h-11 cursor-pointer py-2 font-semibold">Stem mixer</summary>
          <StemMixer isolatedGuitar={trackId === "demo" || analysis?.meta.isolated_guitar}
            availableStems={analysis ? (Object.keys(analysis.stems) as StemKey[]).filter((key) => !!analysis.stems[key]) : ["vocals", "guitar", "bass", "drums"]}
            mixer={mixer} levels={levels} onChange={handleMixerChange} />
        </details>
        </div>
      </div>
    </main>
  );
}
