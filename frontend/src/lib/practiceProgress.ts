export const PRACTICE_PROGRESS_VERSION = 1 as const;
export const PRACTICE_PROGRESS_MAX_BYTES = 256 * 1024;

export interface LoopProgress {
  startSec: number;
  endSec: number;
  completed: number;
  clean: number;
  missed: number;
}

export interface TrackPracticeProgress {
  schemaVersion: typeof PRACTICE_PROGRESS_VERSION;
  trackId: string;
  practiceSeconds: number;
  completedLoops: number;
  cleanPasses: number;
  missedPasses: number;
  currentStreak: number;
  bestStreak: number;
  lastPracticed: string | null;
  loops: Record<string, LoopProgress>;
}

export function emptyPracticeProgress(trackId: string): TrackPracticeProgress {
  return { schemaVersion: PRACTICE_PROGRESS_VERSION, trackId, practiceSeconds: 0, completedLoops: 0,
    cleanPasses: 0, missedPasses: 0, currentStreak: 0, bestStreak: 0, lastPracticed: null, loops: {} };
}

function loopKey(startSec: number, endSec: number) {
  return `${Math.round(startSec * 1000)}:${Math.round(endSec * 1000)}`;
}

export function addPracticeTime(progress: TrackPracticeProgress, seconds = 1): TrackPracticeProgress {
  const amount = Number.isFinite(seconds) ? Math.max(0, Math.min(60, Math.floor(seconds))) : 0;
  if (!amount) return progress;
  return { ...progress, practiceSeconds: progress.practiceSeconds + amount, lastPracticed: new Date().toISOString() };
}

export function recordLoopCompletions(progress: TrackPracticeProgress, startSec: number, endSec: number, count = 1) {
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec) return progress;
  const amount = Math.max(0, Math.min(100, Math.floor(count)));
  const key = loopKey(startSec, endSec);
  const previous = progress.loops[key] ?? { startSec, endSec, completed: 0, clean: 0, missed: 0 };
  return { ...progress, completedLoops: progress.completedLoops + amount,
    lastPracticed: new Date().toISOString(),
    loops: { ...progress.loops, [key]: { ...previous, completed: previous.completed + amount } } };
}

export function recordPassRating(progress: TrackPracticeProgress, startSec: number, endSec: number, clean: boolean) {
  const key = loopKey(startSec, endSec);
  const previous = progress.loops[key] ?? { startSec, endSec, completed: 0, clean: 0, missed: 0 };
  const currentStreak = clean ? progress.currentStreak + 1 : 0;
  return { ...progress, cleanPasses: progress.cleanPasses + Number(clean), missedPasses: progress.missedPasses + Number(!clean),
    currentStreak, bestStreak: Math.max(progress.bestStreak, currentStreak), lastPracticed: new Date().toISOString(),
    loops: { ...progress.loops, [key]: { ...previous, clean: previous.clean + Number(clean), missed: previous.missed + Number(!clean) } } };
}

export function exportPracticeProgress(progress: TrackPracticeProgress) {
  return JSON.stringify(progress, null, 2);
}

export function loadPracticeProgress(trackId: string): TrackPracticeProgress {
  if (typeof localStorage === "undefined") return emptyPracticeProgress(trackId);
  try {
    const raw = localStorage.getItem(`chord-xray:practice-progress:${trackId}`);
    if (!raw) return emptyPracticeProgress(trackId);
    const parsed: unknown = JSON.parse(raw);
    return validProgress(parsed) && parsed.trackId === trackId ? parsed : emptyPracticeProgress(trackId);
  } catch { return emptyPracticeProgress(trackId); }
}

export function savePracticeProgress(progress: TrackPracticeProgress) {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(`chord-xray:practice-progress:${progress.trackId}`, JSON.stringify(progress));
}

function validProgress(value: unknown): value is TrackPracticeProgress {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<TrackPracticeProgress>;
  return item.schemaVersion === PRACTICE_PROGRESS_VERSION && typeof item.trackId === "string" &&
    [item.practiceSeconds, item.completedLoops, item.cleanPasses, item.missedPasses, item.currentStreak, item.bestStreak]
      .every((number) => Number.isSafeInteger(number) && number! >= 0) &&
    (item.lastPracticed === null || typeof item.lastPracticed === "string") &&
    !!item.loops && typeof item.loops === "object" && !Array.isArray(item.loops) &&
    Object.values(item.loops).every((loop) => !!loop && Number.isFinite(loop.startSec) && Number.isFinite(loop.endSec) &&
      loop.startSec >= 0 && loop.endSec > loop.startSec &&
      [loop.completed, loop.clean, loop.missed].every((count) => Number.isSafeInteger(count) && count >= 0));
}

export function importPracticeProgress(json: string, expectedTrackId: string) {
  if (new TextEncoder().encode(json).byteLength > PRACTICE_PROGRESS_MAX_BYTES) throw new Error("Progress file is larger than 256 KiB.");
  let value: unknown;
  try { value = JSON.parse(json); } catch { throw new Error("Progress file is not valid JSON."); }
  if (!validProgress(value)) throw new Error("Progress file has an unsupported format.");
  if (value.trackId !== expectedTrackId) throw new Error("This progress file belongs to a different song.");
  return value;
}

export function mergePracticeProgress(current: TrackPracticeProgress, incoming: TrackPracticeProgress): TrackPracticeProgress {
  const loops = { ...current.loops };
  for (const [key, item] of Object.entries(incoming.loops)) {
    const previous = loops[key];
    loops[key] = previous ? { ...item, completed: Math.max(previous.completed, item.completed),
      clean: Math.max(previous.clean, item.clean), missed: Math.max(previous.missed, item.missed) } : item;
  }
  return { ...current, practiceSeconds: Math.max(current.practiceSeconds, incoming.practiceSeconds),
    completedLoops: Math.max(current.completedLoops, incoming.completedLoops),
    cleanPasses: Math.max(current.cleanPasses, incoming.cleanPasses), missedPasses: Math.max(current.missedPasses, incoming.missedPasses),
    currentStreak: Math.max(current.currentStreak, incoming.currentStreak), bestStreak: Math.max(current.bestStreak, incoming.bestStreak),
    lastPracticed: [current.lastPracticed, incoming.lastPracticed].filter((date): date is string => !!date).sort().at(-1) ?? null,
    loops };
}
