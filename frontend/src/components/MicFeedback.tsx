"use client";

import { useEffect, useRef, useState } from "react";
import type { ChordEvent, TrackAnalysis } from "@/types/analysis";
import type { NoteEvent } from "@/types/analysis";
import { estimateMidiPitch, matchesExpectedPitch } from "@/lib/micScoring";

type BarScore = { hits: number; misses: number };
const EMPTY_BOUNDARIES: number[] = [];

function median(values: number[]) {
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

export function MicFeedback({ analysis, chords, expectedNotes, time, playing }: {
  analysis: TrackAnalysis; chords: ChordEvent[]; expectedNotes: NoteEvent[]; time: number; playing: boolean;
}) {
  const boundaries = analysis.bar_boundaries ?? EMPTY_BOUNDARIES;
  const [micOn, setMicOn] = useState(false);
  const [calibrating, setCalibrating] = useState(false);
  const [timingOffsetMs, setTimingOffsetMs] = useState(0);
  const [scores, setScores] = useState<BarScore[]>([]);
  const [message, setMessage] = useState("");
  const [lastPitch, setLastPitch] = useState<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const frameRef = useRef(0);
  const lastOnsetRef = useRef(0);
  const previousRmsRef = useRef(0);
  const usedCalibrationBeats = useRef(new Set<number>());
  const calibrationDeltas = useRef<number[]>([]);
  const currentRef = useRef({ analysis, chords, expectedNotes, time, timingOffsetMs, calibrating });
  currentRef.current = { analysis, chords, expectedNotes, time, timingOffsetMs, calibrating };

  function stopMic() {
    cancelAnimationFrame(frameRef.current);
    frameRef.current = 0;
    analyserRef.current = null;
    sourceRef.current?.disconnect();
    sourceRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    const context = contextRef.current;
    contextRef.current = null;
    if (context && context.state !== "closed") void context.close();
    setMicOn(false);
    setCalibrating(false);
  }

  useEffect(() => () => {
    cancelAnimationFrame(frameRef.current);
    sourceRef.current?.disconnect();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    if (contextRef.current && contextRef.current.state !== "closed") void contextRef.current.close();
  }, []);

  useEffect(() => {
    if (micOn) setScores(Array(Math.max(0, boundaries.length - 1))
      .fill(null).map(() => ({ hits: 0, misses: 0 })));
  }, [boundaries, micOn]);

  async function startMic() {
    setMessage("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setMessage("Microphone input is unavailable in this browser. Try a secure page or localhost.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      } });
      streamRef.current = stream;
      const context = new AudioContext();
      contextRef.current = context;
      const source = context.createMediaStreamSource(stream);
      sourceRef.current = source;
      const analyser = context.createAnalyser();
      analyserRef.current = analyser;
      analyser.fftSize = 4096;
      source.connect(analyser);
      await context.resume();
      const samples = new Float32Array(analyser.fftSize);
      previousRmsRef.current = 0;
      lastOnsetRef.current = 0;
      setScores(Array(Math.max(0, boundaries.length - 1)).fill(null).map(() => ({ hits: 0, misses: 0 })));
      setMicOn(true);
      setMessage("Mic is on in this tab. Play along; no audio is recorded or sent.");

      const readFrame = () => {
        if (analyserRef.current !== analyser || context.state === "closed") return;
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        const rms = Math.sqrt(sum / samples.length);
        const now = performance.now();
        const onset = rms > 0.012 && rms > Math.max(0.008, previousRmsRef.current * 1.45)
          && now - lastOnsetRef.current > 100;
        previousRmsRef.current = previousRmsRef.current * 0.72 + rms * 0.28;
        if (onset) {
          lastOnsetRef.current = now;
          const pitch = estimateMidiPitch(samples, context.sampleRate);
          if (pitch && pitch.confidence >= 0.3) {
            setLastPitch(pitch.midi);
            scorePitch(pitch.midi);
          } else {
            setMessage("Attack detected, but no stable pitch was clear. Try one note or a cleaner chord.");
          }
        }
        frameRef.current = requestAnimationFrame(readFrame);
      };
      frameRef.current = requestAnimationFrame(readFrame);
    } catch (error) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      analyserRef.current = null;
      sourceRef.current?.disconnect();
      sourceRef.current = null;
      if (contextRef.current && contextRef.current.state !== "closed") void contextRef.current.close();
      contextRef.current = null;
      const name = error instanceof DOMException ? error.name : "";
      setMessage(name === "NotAllowedError"
        ? "Microphone permission was not granted. You can keep practicing without mic feedback."
        : "Could not start the microphone. Check that it is connected and available.");
    }
  }

  function scorePitch(midi: number) {
    const state = currentRef.current;
    const effectiveTime = Math.max(0, state.time - state.timingOffsetMs / 1000);
    if (state.calibrating) {
      const nearest = state.analysis.beats.reduce((best, beat, index) =>
        Math.abs(beat - state.time) < Math.abs(state.analysis.beats[best] - state.time) ? index : best, 0);
      const beatTime = state.analysis.beats[nearest];
      if (Math.abs(beatTime - state.time) <= 0.35 && !usedCalibrationBeats.current.has(nearest)) {
        usedCalibrationBeats.current.add(nearest);
        calibrationDeltas.current.push(state.time - beatTime);
        if (calibrationDeltas.current.length >= 4) {
          const offset = Math.max(-250, Math.min(250,
            Math.round(median(calibrationDeltas.current.slice(0, 4)) * 1000)));
          setTimingOffsetMs(offset);
          setCalibrating(false);
          setMessage(`Timing offset set to ${offset > 0 ? "+" : ""}${offset} ms from four played beats.`);
        } else {
          setMessage(`Calibration: ${calibrationDeltas.current.length}/4 beats heard. Keep playing on the click.`);
        }
      }
      return;
    }

    const barBoundaries = state.analysis.bar_boundaries ?? [];
    const barIndex = barBoundaries.findLastIndex((boundary) => boundary <= effectiveTime);
    if (barIndex < 0 || barIndex >= barBoundaries.length - 1) return;
    const chord = state.chords.find((item) => effectiveTime >= item.start_sec && effectiveTime < item.end_sec);
    if (!chord || chord.symbol === "N.C.") {
      setMessage("No chord is expected at this point in the chart.");
      return;
    }
    const expectedNotes = state.expectedNotes.filter((note) =>
      effectiveTime >= note.start_sec - 0.08 && effectiveTime <= note.end_sec + 0.08).map((note) => note.midi);
    const hit = matchesExpectedPitch(midi, chord.symbol, expectedNotes);
    setScores((current) => current.map((score, index) => index !== barIndex ? score : {
      hits: score.hits + Number(hit), misses: score.misses + Number(!hit),
    }));
    setMessage(hit ? `Pitch ${midi} fits ${chord.symbol}.` : `Pitch ${midi} did not match the expected ${chord.symbol}.`);
  }

  function beginCalibration() {
    usedCalibrationBeats.current.clear();
    calibrationDeltas.current = [];
    setCalibrating(true);
    setMessage("Play one clear note on each of the next four beats. Turn on the metronome for an easier reference.");
  }

  return <section className="studio-panel space-y-3" aria-labelledby="mic-feedback-title">
    <div>
      <h2 id="mic-feedback-title" className="text-xl font-semibold">Mic practice feedback</h2>
      <p className="text-sm text-[#c7bfb5]">
        Optional and off by default. The browser asks before access. If enabled, pitch and onset checks run in this tab; audio is not recorded or uploaded.
      </p>
    </div>
    {!micOn ? <button className="playalong-button" type="button" onClick={() => void startMic()}>
      Turn on mic feedback
    </button> : <div className="flex flex-wrap items-center gap-2">
      <span role="status">Mic on · last pitch {lastPitch ?? "—"}</span>
      <button className="playalong-button" type="button" disabled={!playing || calibrating || analysis.beats.length < 4}
        onClick={beginCalibration}>{calibrating ? "Calibrating…" : "Calibrate timing"}</button>
      <button className="playalong-button" type="button" onClick={stopMic}>Turn mic off</button>
      <label className="flex items-center gap-2 text-sm">Timing offset {timingOffsetMs} ms
        <input aria-label="Microphone timing offset" type="range" min="-250" max="250" step="5"
          value={timingOffsetMs} onChange={(event) => setTimingOffsetMs(Number(event.target.value))} />
      </label>
    </div>}
    {micOn && <div role="grid" aria-label="Per-bar pitch feedback" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {scores.map((score, index) => {
        const status = score.hits && score.misses ? "mixed" : score.hits ? "hit" : score.misses ? "miss" : "waiting";
        const tone = status === "hit" ? "border-[#7A9A7E]" : status === "miss" ? "border-[#C26D53]" : "border-[#51483e]";
        return <div role="gridcell" key={index} aria-label={`Bar ${index + 1}: ${status}, ${score.hits} hits, ${score.misses} misses`}
          data-feedback={status} className={`rounded border ${tone} bg-[#171513] p-2 text-sm`}>
          Bar {index + 1} · {status}<div className="text-xs text-[#c7bfb5]">{score.hits} hit · {score.misses} miss</div>
        </div>;
      })}
      {!boundaries.length && <p>No bar grid is available for a per-bar score.</p>}
    </div>}
    {message && <p role="status" aria-live="polite" className="text-sm text-[#c7bfb5]">{message}</p>}
    {micOn && <p className="text-xs text-[#c7bfb5]">Pitch is compared with the estimated guitar notes when available, otherwise with the chord tones. Results are practice guidance, not an accuracy guarantee.</p>}
  </section>;
}
