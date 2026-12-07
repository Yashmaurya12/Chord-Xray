export function estimateTapTempo(tapTimesMs: number[]): number | null {
  if (tapTimesMs.length < 3) return null;
  const intervals = tapTimesMs.slice(1).map((time, index) => time - tapTimesMs[index])
    .filter((interval) => Number.isFinite(interval) && interval >= 200 && interval <= 2000)
    .sort((a, b) => a - b);
  if (intervals.length < 2) return null;
  const middle = Math.floor(intervals.length / 2);
  const median = intervals.length % 2
    ? intervals[middle]
    : (intervals[middle - 1] + intervals[middle]) / 2;
  return Math.round((60000 / median) * 10) / 10;
}
