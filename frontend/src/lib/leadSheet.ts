import type { ChordEvent } from "@/types/analysis";
import type { ChordProLine } from "@/lib/chordProExport";

export interface LeadSheetWord {
  text: string;
  chords: string[];
}

export interface LeadSheetLine {
  section: string;
  words: LeadSheetWord[];
  text: string;
  trailingChords: string[];
}

export function buildLeadSheetLines(lines: ChordProLine[], chords: ChordEvent[]): LeadSheetLine[] {
  return lines.map((line, index) => {
    const nextTime = lines[index + 1]?.time ?? Infinity;
    const activeBefore = chords.filter((chord) => chord.symbol !== "N.C." && chord.start_sec < line.time && chord.end_sec > line.time).slice(-1);
    const startsOnLine = chords.filter((chord) => chord.symbol !== "N.C." && chord.start_sec >= line.time && chord.start_sec < nextTime);
    const events = [...activeBefore, ...startsOnLine];
    const words: LeadSheetWord[] = (line.words ?? []).map((word) => ({ text: word.text, chords: [] }));
    const trailingChords: string[] = [];

    for (const chord of events) {
      if (!words.length) {
        trailingChords.push(chord.symbol);
        continue;
      }
      let target = (line.words ?? []).findIndex((word) => word.time >= chord.start_sec);
      if (target < 0 && chord.start_sec <= (line.words?.[0]?.time ?? Infinity)) target = 0;
      if (target < 0) trailingChords.push(chord.symbol);
      else words[target].chords.push(chord.symbol);
    }

    return { section: line.section ?? "", words, text: line.text, trailingChords };
  });
}

export function groupLeadSheetChords(chords: ChordEvent[], size = 8) {
  const symbols = chords.filter((chord) => chord.symbol !== "N.C.").map((chord) => chord.symbol);
  const safeSize = Math.max(1, Math.floor(size));
  const groups: string[][] = [];
  for (let index = 0; index < symbols.length; index += safeSize) groups.push(symbols.slice(index, index + safeSize));
  return groups;
}
