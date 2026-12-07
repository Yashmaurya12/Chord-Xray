export function isChordWithinNextBeat(currentTimeSec: number, chordStartSec: number, bpm: number) {
  if (![currentTimeSec, chordStartSec, bpm].every(Number.isFinite) || bpm <= 0 || chordStartSec <= currentTimeSec) return false;
  return chordStartSec - currentTimeSec <= 60 / bpm;
}
