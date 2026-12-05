import { InstrumentMode, NoteEvent } from "@/types/analysis";

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

const GUITAR_TUNING: Record<number, number> = {
  1: 64, // E4
  2: 59, // B3
  3: 55, // G3
  4: 50, // D3
  5: 45, // A2
  6: 40, // E2
};
const GUITAR_TUNINGS: Record<string, Record<number, number>> = {
  standard: GUITAR_TUNING,
  half_step_down: { 1: 63, 2: 58, 3: 54, 4: 49, 5: 44, 6: 39 },
  drop_d: { 1: 64, 2: 59, 3: 55, 4: 50, 5: 45, 6: 38 },
  dadgad: { 1: 62, 2: 57, 3: 55, 4: 50, 5: 45, 6: 38 },
};

const BASS_TUNING: Record<number, number> = {
  1: 43, // G2
  2: 38, // D2
  3: 33, // A1
  4: 28, // E1
};

function midiToPitchName(midi: number): string {
  const octave = Math.floor(midi / 12) - 1;
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${octave}`;
}

function getCandidates(
  midi: number,
  tuning: Record<number, number>,
  maxFret = 24
): [number, number][] {
  const candidates: [number, number][] = [];
  const strings = Object.keys(tuning)
    .map(Number)
    .sort((a, b) => a - b);

  for (const s of strings) {
    const fret = midi - tuning[s];
    if (fret >= 0 && fret <= maxFret) {
      candidates.push([s, fret]);
    }
  }
  return candidates;
}

function emissionCost(fret: number): number {
  if (fret === 0) return 0.2;
  if (fret <= 5) return 0.5 + fret * 0.08;
  if (fret <= 12) return 0.9 + (fret - 5) * 0.14;
  return 2.0 + (fret - 12) * 0.35;
}

function transitionCost(
  prev: [number, number],
  curr: [number, number],
  dtSec: number
): number {
  const [s1, f1] = prev;
  const [s2, f2] = curr;

  if (dtSec < 0.035 && s1 === s2) return 1e6;
  if (f1 === 0 || f2 === 0) return 0.35 + Math.abs(s1 - s2) * 0.12;

  const fretDist = Math.abs(f1 - f2);
  const stringDist = Math.abs(s1 - s2);
  const shiftCost = fretDist <= 3 ? fretDist * 0.35 : 1.05 + (fretDist - 3) * 0.85;
  const tempoFactor = dtSec < 0.18 ? 1.4 : 1.0;
  return (shiftCost + stringDist * 0.2) * tempoFactor;
}

/**
 * Transpose a sequence of NoteEvents by `semitones` and re-solve ergonomic
 * (string, fret) positions via Viterbi dynamic programming.
 */
export function transposeNotes(
  notes: NoteEvent[],
  instrument: InstrumentMode,
  semitones: number,
  capo = 0,
  polyphonic = false,
  tuningName = "standard",
  position?: number
): NoteEvent[] {
  if ((!semitones && !capo && tuningName === (instrument === "guitar" ? "standard" : "bass4") && !position) || notes.length === 0) return notes;

  const tuning = instrument === "guitar" ? (GUITAR_TUNINGS[tuningName] ?? GUITAR_TUNING)
    : tuningName === "bass5" ? { 1: 43, 2: 38, 3: 33, 4: 28, 5: 23 } : BASS_TUNING;
  const shifted = notes.map((note) => {
    const midi = note.midi + semitones;
    return { ...note, midi, pitch_name: midiToPitchName(midi) };
  });
  const candidateLists = shifted.map((note) => {
    const candidates = getCandidates(note.midi - capo, tuning, 24 - capo);
    if (!position) return candidates;
    const limited = candidates.filter(([, fret]) => fret === 0 || (position <= fret && fret <= position + 4));
    return limited.length ? limited : candidates;
  });
  if (polyphonic) {
    const occupiedUntil = new Map<number, number>();
    return shifted.flatMap((note, index) => {
      const position = [...candidateLists[index]]
        .sort((a, b) => emissionCost(a[1]) - emissionCost(b[1]))
        .find(([string]) => (occupiedUntil.get(string) ?? 0) <= note.start_sec);
      if (!position) return [];
      const [string, fret] = position;
      occupiedUntil.set(string, note.end_sec);
      return [{ ...note, string, fret }];
    });
  }
  const validIndices: number[] = [];
  for (let i = 0; i < shifted.length; i++) {
    if (candidateLists[i].length > 0) validIndices.push(i);
  }
  if (validIndices.length === 0) return [];

  const nSteps = validIndices.length;
  const dp: number[][] = [];
  const backptr: number[][] = [];

  const firstCands = candidateLists[validIndices[0]];
  dp.push(firstCands.map(([, f]) => emissionCost(f)));
  backptr.push(new Array(firstCands.length).fill(-1));

  for (let t = 1; t < nSteps; t++) {
    const prevIdx = validIndices[t - 1];
    const currIdx = validIndices[t];
    const dt = Math.max(0, shifted[currIdx].start_sec - shifted[prevIdx].start_sec);
    const prevCands = candidateLists[prevIdx];
    const currCands = candidateLists[currIdx];

    const currDp: number[] = [];
    const currBp: number[] = [];

    for (const currPos of currCands) {
      const emit = emissionCost(currPos[1]);
      let bestCost = Infinity;
      let bestPrev = 0;
      for (let p = 0; p < prevCands.length; p++) {
        const cost = dp[t - 1][p] + transitionCost(prevCands[p], currPos, dt) + emit;
        if (cost < bestCost) {
          bestCost = cost;
          bestPrev = p;
        }
      }
      currDp.push(bestCost);
      currBp.push(bestPrev);
    }

    dp.push(currDp);
    backptr.push(currBp);
  }

  const chosen = new Array<number>(nSteps).fill(0);
  let bestLast = 0;
  for (let i = 1; i < dp[nSteps - 1].length; i++) {
    if (dp[nSteps - 1][i] < dp[nSteps - 1][bestLast]) bestLast = i;
  }
  chosen[nSteps - 1] = bestLast;
  for (let t = nSteps - 1; t > 0; t--) {
    chosen[t - 1] = backptr[t][chosen[t]];
  }

  const out = [...shifted];
  for (let t = 0; t < nSteps; t++) {
    const idx = validIndices[t];
    const [str, fret] = candidateLists[idx][chosen[t]];
    out[idx] = { ...out[idx], string: str, fret };
  }
  return validIndices.map((index) => out[index]);
}
