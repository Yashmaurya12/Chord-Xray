export interface GuidedPassResult {
  cleanPasses: number;
  playbackRate: number;
  advanced: boolean;
  finished: boolean;
}

export function clampPracticeRate(rate: number): number {
  return Math.round(Math.max(0.5, Math.min(1, Number.isFinite(rate) ? rate : 0.65)) * 100) / 100;
}

export function recordCleanPracticePass(
  playbackRate: number,
  cleanPasses: number,
  requiredPasses: number,
  step: number,
): GuidedPassResult {
  const rate = clampPracticeRate(playbackRate);
  const required = Math.max(1, Math.min(8, Math.floor(requiredPasses) || 1));
  const count = Math.max(0, Math.floor(cleanPasses)) + 1;
  if (count < required) return { cleanPasses: count, playbackRate: rate, advanced: false, finished: false };

  const safeStep = Math.max(0.01, Math.min(0.2, Number.isFinite(step) ? step : 0.05));
  const nextRate = clampPracticeRate(rate + safeStep);
  return {
    cleanPasses: nextRate > rate ? 0 : count,
    playbackRate: nextRate,
    advanced: nextRate > rate,
    finished: nextRate >= 1,
  };
}
