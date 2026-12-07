export interface TabRhythmPosition {
  bar: number;
  beat: number;
  subdivision: "on" | "&" | "late";
  duration: string;
}

export function getTabRhythmPosition(startSec: number, endSec: number, beats: number[], bars: number[], meter: string): TabRhythmPosition | null {
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec || !beats.length) return null;
  const validBeats = beats.filter(Number.isFinite).sort((a, b) => a - b);
  if (!validBeats.length) return null;
  const beatIndex = validBeats.findLastIndex((beat) => beat <= startSec);
  const priorBeat = validBeats[Math.max(0, beatIndex)];
  const nextBeat = validBeats[Math.max(0, beatIndex) + 1];
  const beatLength = nextBeat ? nextBeat - priorBeat : validBeats.length > 1
    ? validBeats.at(-1)! - validBeats.at(-2)! : 60 / 120;
  if (!(beatLength > 0)) return null;

  const barIndex = bars.findLastIndex((edge) => edge <= startSec);
  const barStart = barIndex >= 0 ? bars[barIndex] : validBeats[0];
  const beatInBar = validBeats.filter((beat) => beat >= barStart && beat <= startSec).length || 1;
  const withinBeat = Math.max(0, startSec - priorBeat) / beatLength;
  const subdivision = withinBeat < 0.25 ? "on" : withinBeat < 0.75 ? "&" : "late";
  const eighths = Math.max(1, Math.round((endSec - startSec) / beatLength * 2));
  const duration = eighths === 1 ? "eighth" : eighths === 2 ? "quarter" : eighths === 3 ? "dotted quarter"
    : eighths === 4 ? "half" : eighths === 8 ? "whole" : `${eighths} eighths`;
  const beatsPerBar = Number(meter.split("/")[0]) || 4;
  return { bar: Math.max(1, barIndex + 1), beat: Math.min(beatsPerBar, beatInBar), subdivision, duration };
}

export function formatTabRhythm(position: TabRhythmPosition | null) {
  if (!position) return "Rhythm unavailable";
  return `Bar ${position.bar} · Beat ${position.beat}${position.subdivision === "on" ? "" : position.subdivision === "&" ? " &" : " late"} · ${position.duration}`;
}
