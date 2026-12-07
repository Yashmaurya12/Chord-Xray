import type { ChordEvent } from "@/types/analysis";
import { getChord, parseChordName, transposeChord } from "./chordDatabase";

export interface HardChordChange {
  from: string;
  to: string;
  atSec: number;
  startSec: number;
  endSec: number;
  shapeDistance: number;
  occurrences: number;
}

function distanceBetweenShapes(left: number[], right: number[]) {
  return left.reduce((score, fret, index) => {
    const next = right[index];
    if (fret < 0 && next < 0) return score;
    if (fret < 0 || next < 0) return score + 2.5;
    return score + Math.abs(fret - next);
  }, 0) / Math.max(1, left.length);
}

function shapeDistance(from: string, to: string, capo: number) {
  const fromShape = transposeChord(from, -capo) ?? from;
  const toShape = transposeChord(to, -capo) ?? to;
  const left = getChord(fromShape), right = getChord(toShape);
  if (!left.length || !right.length) return null;
  return Math.min(...left.flatMap((a) => right.map((b) => {
    const barreCost = (a.type === "barre" ? 1 : 0) + (b.type === "barre" ? 1 : 0);
    return distanceBetweenShapes(a.frets, b.frets) + barreCost;
  })));
}

export function findHardChordChanges(
  chords: ChordEvent[], bpm: number, meter: string, duration: number, capo = 0, limit = 5,
): HardChordChange[] {
  const beatsPerBar = Number(meter.split("/")[0]) === 3 ? 3 : 4;
  const barDuration = beatsPerBar * 60 / (bpm > 0 ? bpm : 120);
  const grouped = new Map<string, HardChordChange>();
  const timeline = [...chords].filter((chord) => parseChordName(chord.symbol))
    .sort((a, b) => a.start_sec - b.start_sec);

  for (let index = 1; index < timeline.length; index++) {
    const previous = timeline[index - 1], current = timeline[index];
    if (previous.symbol === current.symbol || current.start_sec <= previous.start_sec) continue;
    const key = `${previous.symbol}|${current.symbol}`;
    const existing = grouped.get(key);
    if (existing) {
      existing.occurrences++;
      continue;
    }
    const distance = shapeDistance(previous.symbol, current.symbol, capo);
    if (distance === null) continue;
    const atSec = current.start_sec;
    grouped.set(key, {
      from: previous.symbol, to: current.symbol, atSec,
      startSec: Math.max(0, atSec - barDuration),
      endSec: Math.min(duration, atSec + barDuration),
      shapeDistance: Number(distance.toFixed(2)), occurrences: 1,
    });
  }
  return [...grouped.values()].filter((item) => item.endSec - item.startSec >= 0.5)
    .sort((a, b) => b.shapeDistance - a.shapeDistance || b.occurrences - a.occurrences)
    .slice(0, Math.max(0, limit));
}
