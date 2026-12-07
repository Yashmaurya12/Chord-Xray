"use client";

import { useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { exportPracticeProgress, importPracticeProgress, mergePracticeProgress } from "@/lib/practiceProgress";
import type { TrackPracticeProgress } from "@/lib/practiceProgress";

function timeLabel(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

export function PracticeProgress({ trackId, progress, onImport }: {
  trackId: string;
  progress: TrackPracticeProgress;
  onImport: (progress: TrackPracticeProgress) => void;
}) {
  const input = useRef<HTMLInputElement | null>(null);
  const [message, setMessage] = useState("");

  function download() {
    const url = URL.createObjectURL(new Blob([exportPracticeProgress(progress)], { type: "application/json" }));
    const link = window.document.createElement("a");
    link.href = url;
    link.download = `chord-xray-progress-${trackId.slice(0, 12)}.json`;
    link.click();
    URL.revokeObjectURL(url);
    setMessage("Practice progress exported.");
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const imported = importPracticeProgress(await file.text(), trackId);
      onImport(mergePracticeProgress(progress, imported));
      setMessage("Progress merged with the saved record for this song.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not import this progress file.");
    }
  }

  const loops = Object.values(progress.loops).filter((loop) => loop.completed > 0)
    .sort((a, b) => b.completed - a.completed).slice(0, 3);

  return <details className="rounded-lg border border-[#51483e] bg-[#171513] p-3">
    <summary className="cursor-pointer font-semibold">Practice progress</summary>
    <div className="mt-3 space-y-3">
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm" aria-label="Practice progress summary">
        <span>Time <strong>{timeLabel(progress.practiceSeconds)}</strong></span>
        <span>Loop passes <strong>{progress.completedLoops}</strong></span>
        <span>Clean <strong>{progress.cleanPasses}</strong></span>
        <span>Missed <strong>{progress.missedPasses}</strong></span>
        <span>Streak <strong>{progress.currentStreak}</strong> · Best <strong>{progress.bestStreak}</strong></span>
        {progress.lastPracticed && <span>Last practice <strong>{new Date(progress.lastPracticed).toLocaleDateString()}</strong></span>}
      </div>
      {loops.length > 0 && <ul className="list-inside list-disc text-sm text-[#c7bfb5]" aria-label="Most practiced loops">
        {loops.map((loop) => <li key={`${loop.startSec}-${loop.endSec}`}>
          {timeLabel(loop.startSec)}–{timeLabel(loop.endSec)}: {loop.completed} passes, {loop.clean} clean
        </li>)}
      </ul>}
      <div className="flex flex-wrap gap-2">
        <button className="playalong-button" type="button" onClick={download}>Export progress JSON</button>
        <button className="playalong-button" type="button" onClick={() => input.current?.click()}>Import progress JSON</button>
        <input ref={input} type="file" accept="application/json,.json" className="sr-only"
          aria-label="Choose practice progress JSON" onChange={(event) => void upload(event)} />
      </div>
      <p className="text-xs text-[#c7bfb5]">Progress stays in this browser. Import checks the song ID and merges totals without reducing saved progress.</p>
      {message && <p role="status" className="text-sm">{message}</p>}
    </div>
  </details>;
}
