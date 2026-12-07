export function nextTabNoteIndex(current: number, key: string, count: number): number | null {
  if (!count || !["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowDown", "Home", "End"].includes(key)) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const direction = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
  return Math.max(0, Math.min(count - 1, current + direction));
}
