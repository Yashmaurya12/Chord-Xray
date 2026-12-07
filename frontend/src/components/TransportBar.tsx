"use client";

import React from "react";
import { Pause, Play, RotateCcw, Repeat } from "lucide-react";
import { LoopRegion } from "@/types/analysis";

interface TransportBarProps {
  isPlaying: boolean;
  currentTimeSec: number;
  durationSec: number;
  playbackRate: number;
  loop: LoopRegion;
  onTogglePlay: () => void;
  onSeek: (sec: number) => void;
  onRateChange: (rate: number) => void;
  onSetLoopA: () => void;
  onSetLoopB: () => void;
  onLoopStartChange: (sec: number) => void;
  onLoopEndChange: (sec: number) => void;
  onToggleLoop: () => void;
  onClearLoop: () => void;
  positionLabel?: string;
  currentChord?: string;
  nextChord?: string;
  countIn: boolean;
  onCountInChange: (enabled: boolean) => void;
}

function formatTime(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(2).padStart(5, "0")}`;
}

export function TransportBar({
  isPlaying,
  currentTimeSec,
  durationSec,
  playbackRate,
  loop,
  onTogglePlay,
  onSeek,
  onRateChange,
  onSetLoopA,
  onSetLoopB,
  onLoopStartChange,
  onLoopEndChange,
  onToggleLoop,
  onClearLoop,
  positionLabel,
  currentChord,
  nextChord,
  countIn,
  onCountInChange,
}: TransportBarProps) {
  return (
    <div className="studio-transport bg-[#1C1A18] border border-[#2E2B27] rounded-sm p-3 flex flex-col gap-3">
      {/* Scrubber with A-B Loop Highlight */}
      <div className="relative flex items-center gap-3">
        <span className="font-mono-tabular text-xs text-[#EAE5DC] w-16">
          {formatTime(currentTimeSec)}
        </span>

        <div className="relative flex-1 flex min-w-0 items-center">
          {loop.startSec !== null && loop.endSec !== null && durationSec > 0 && (
            <div
              className="absolute h-2 pointer-events-none rounded-xs"
              style={{
                left: `${(loop.startSec / durationSec) * 100}%`,
                width: `${Math.max(0.5, ((loop.endSec - loop.startSec) / durationSec) * 100)}%`,
                backgroundColor: loop.enabled
                  ? "rgba(122, 154, 126, 0.45)"
                  : "rgba(122, 154, 126, 0.2)",
              }}
            />
          )}
          <input
            type="range"
            min={0}
            max={durationSec || 1}
            step={0.01}
            value={Math.min(currentTimeSec, durationSec || 1)}
            onChange={(e) => onSeek(parseFloat(e.target.value))}
            aria-label="Track timeline"
            className="studio-slider w-full relative z-10"
          />
          {loop.startSec !== null && durationSec > 0 && <input type="range" min={0} max={durationSec} step={0.01}
            value={Math.min(durationSec, loop.startSec)} aria-label="Loop start handle" title="Drag loop start"
            className="loop-handle loop-handle-start" onChange={(event) => onLoopStartChange(Number(event.target.value))} />}
          {loop.endSec !== null && durationSec > 0 && <input type="range" min={0} max={durationSec} step={0.01}
            value={Math.min(durationSec, loop.endSec)} aria-label="Loop end handle" title="Drag loop end"
            className="loop-handle loop-handle-end" onChange={(event) => onLoopEndChange(Number(event.target.value))} />}
        </div>

        <span className="font-mono-tabular text-xs text-[#968E84] w-16 text-right">
          {formatTime(durationSec)}
        </span>
      </div>

      {/* Controls Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Play, restart, speed, and loop controls */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={isPlaying ? "Pause playback" : "Start playback"}
            aria-pressed={isPlaying}
            className="flex items-center gap-2 px-4 min-h-11 bg-[#D4845A] text-[#141312] font-semibold text-xs tracking-wide rounded-sm hover:bg-[#df926a] transition-colors cursor-pointer"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {isPlaying ? "PAUSE" : "PLAY"}
          </button>

          <button
            type="button"
            onClick={() => onSeek(0)}
            title="Return to start" aria-label="Return to start"
            className="p-1.5 bg-[#141312] border border-[#2E2B27] text-[#968E84] hover:text-[#EAE5DC] rounded-sm transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>

        </div>

        <StudioSwitch checked={countIn} onChange={onCountInChange} title="Play a count-in before playback">Count in</StudioSwitch>

        {/* Center: Pitch-Preserving Speed (0.5x - 1.0x) */}
        <div className="flex items-center gap-2 bg-[#141312] border border-[#2E2B27] rounded-sm px-3 py-1">
          <span className="text-[10px] tracking-wider text-[#968E84] uppercase">
            SPEED
          </span>
          <input
            type="range"
            min={0.5}
            max={1.0}
            step={0.05}
            value={playbackRate}
            onChange={(e) => onRateChange(parseFloat(e.target.value))}
            aria-label="Playback speed"
            className="studio-slider w-24"
          />
          <span className="font-mono-tabular text-xs font-semibold text-[#EAE5DC] w-10 text-right">
            {playbackRate.toFixed(2)}x
          </span>
        </div>

        {/* Right: A-B Loop & Instrument Toggle */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center border border-[#2E2B27] rounded-sm overflow-hidden">
            <button
              type="button"
              onClick={onSetLoopA}
              title="Set Loop Start (A)"
              aria-label={`Set loop start A${loop.startSec !== null ? ` at ${formatTime(loop.startSec)}` : ""}`}
              className="px-2 py-1 text-[11px] font-mono-tabular bg-[#141312] text-[#EAE5DC] hover:bg-[#23201D] border-r border-[#2E2B27] cursor-pointer"
            >
              A{loop.startSec !== null ? `:${loop.startSec.toFixed(1)}` : ""}
            </button>
            <button
              type="button"
              onClick={onSetLoopB}
              title="Set Loop End (B)"
              aria-label={`Set loop end B${loop.endSec !== null ? ` at ${formatTime(loop.endSec)}` : ""}`}
              className="px-2 py-1 text-[11px] font-mono-tabular bg-[#141312] text-[#EAE5DC] hover:bg-[#23201D] border-r border-[#2E2B27] cursor-pointer"
            >
              B{loop.endSec !== null ? `:${loop.endSec.toFixed(1)}` : ""}
            </button>
            <button
              type="button"
              onClick={onToggleLoop}
              disabled={loop.startSec === null || loop.endSec === null}
              title="Toggle A-B Loop"
              aria-label="Toggle A-B loop" aria-pressed={loop.enabled}
              className={`px-2 min-h-11 text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-40 ${
                loop.enabled
                  ? "bg-[#7A9A7E] text-[#141312]"
                  : "bg-[#141312] text-[#968E84] hover:text-[#EAE5DC]"
              }`}
            >
              <Repeat className="w-3 h-3" />
              LOOP
            </button>
            {(loop.startSec !== null || loop.endSec !== null) && (
              <button
                type="button"
                onClick={onClearLoop}
                title="Clear A-B Loop"
                aria-label="Clear A-B loop"
                className="px-1.5 py-1 text-[11px] font-mono-tabular bg-[#141312] text-[#C26D53] hover:bg-[#23201D] border-l border-[#2E2B27] cursor-pointer"
              >
                ×
              </button>
            )}
          </div>

        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-[#45403a] pt-2 text-sm">
        <span aria-live="off">{positionLabel ?? "Track position"}</span>
        <span className="flex flex-wrap gap-x-3" aria-live="polite">
          <span>Now <strong>{currentChord ?? "—"}</strong></span>
          <span>Next <strong>{nextChord ?? "—"}</strong></span>
        </span>
      </div>
    </div>
  );
}

function StudioSwitch({ checked, onChange, title, children }: {
  checked: boolean; onChange: (value: boolean) => void; title: string; children: React.ReactNode;
}) {
  return <button type="button" role="switch" aria-checked={checked} title={title}
    className="studio-switch text-sm" onClick={() => onChange(!checked)}>
    <span aria-hidden="true" className="studio-switch-track" />{children}
  </button>;
}
