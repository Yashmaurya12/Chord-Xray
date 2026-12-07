import { CHORD_TYPES, NOTE_VALUES, parseChordName } from "./chordDatabase";

export function estimateMidiPitch(samples: Float32Array, sampleRate: number) {
  const stride = 2;
  const length = Math.floor(samples.length / stride);
  if (length < 256 || !Number.isFinite(sampleRate) || sampleRate <= 0) return null;
  const reduced = new Float32Array(length);
  let mean = 0;
  for (let index = 0; index < length; index++) mean += samples[index * stride];
  mean /= length;
  let energy = 0;
  for (let index = 0; index < length; index++) {
    const value = samples[index * stride] - mean;
    reduced[index] = value;
    energy += value * value;
  }
  if (Math.sqrt(energy / length) < 0.006) return null;

  const effectiveRate = sampleRate / stride;
  const minLag = Math.max(2, Math.floor(effectiveRate / 1000));
  const maxLag = Math.min(Math.floor(effectiveRate / 35), Math.floor(length * 0.45));
  let bestLag = 0;
  let bestScore = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let product = 0, leftEnergy = 0, rightEnergy = 0;
    for (let index = 0; index < length - lag; index++) {
      const left = reduced[index], right = reduced[index + lag];
      product += left * right;
      leftEnergy += left * left;
      rightEnergy += right * right;
    }
    const score = product / Math.sqrt(Math.max(1e-12, leftEnergy * rightEnergy));
    if (score > bestScore) { bestLag = lag; bestScore = score; }
  }
  const frequency = effectiveRate / bestLag;
  if (!bestLag || bestScore < 0.25 || frequency < 35 || frequency > 1000) return null;
  return { midi: Math.round(69 + 12 * Math.log2(frequency / 440)), confidence: bestScore };
}

export function chordPitchClasses(symbol: string): number[] {
  const chord = parseChordName(symbol);
  const root = chord ? NOTE_VALUES[chord.root] : undefined;
  const intervals = chord ? CHORD_TYPES[chord.quality]?.intervals : undefined;
  return root === undefined || !intervals ? [] : [...new Set(intervals.map((interval) => (root + interval) % 12))];
}

export function matchesExpectedPitch(midi: number, chord: string, expectedNotes: number[] = []): boolean {
  const noteMatch = expectedNotes.some((note) => Math.abs(note - midi) <= 1);
  const chordMatch = chordPitchClasses(chord).includes(((midi % 12) + 12) % 12);
  return noteMatch || chordMatch;
}
