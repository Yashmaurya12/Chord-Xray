export const AUDIO_STEM_DRIFT_TOLERANCE_SEC = 0.06;
export const METRONOME_LOOKAHEAD_SEC = 0.12;

export function secondsPerBeat(bpm: number) {
  const safeBpm = Number.isFinite(bpm) ? Math.max(30, Math.min(300, bpm)) : 120;
  return 60 / safeBpm;
}

export function shouldScheduleMetronomeClick(nextTime: number, audioTime: number, lookahead = METRONOME_LOOKAHEAD_SEC) {
  return Number.isFinite(nextTime) && Number.isFinite(audioTime) && nextTime <= audioTime + lookahead;
}

export function isMetronomeDownbeat(beatIndex: number) {
  return beatIndex === 0;
}

export function shouldResyncStem(stemTime: number, masterTime: number, tolerance = AUDIO_STEM_DRIFT_TOLERANCE_SEC) {
  return Number.isFinite(stemTime) && Number.isFinite(masterTime) && Math.abs(stemTime - masterTime) > tolerance;
}
