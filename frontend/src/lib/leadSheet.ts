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

// Keep spaces with their words and use character positions for scripts without spaces.
function lyricParts(text: string): string[] {
  return text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]\s*|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+\s*|\s+/gu) ?? [];
}

export function buildLeadSheetLines(lines: ChordProLine[], chords: ChordEvent[]): LeadSheetLine[] {
  const events = chords.filter((chord, index) => chord.symbol !== "N.C." &&
    (index === 0 || chords[index - 1].symbol !== chord.symbol));
  let cursor = 0;
  return lines.map((line, index) => {
    const end = lines[index + 1]?.time ?? Math.max(line.time + 2, ...events.map((event) => event.end_sec));
    const parts = lyricParts(line.text);
    const timed = line.words?.length ? line.words : parts.map((text, i) => ({
      text, time: line.time + (end - line.time) * i / Math.max(1, parts.length),
    }));
    const words = timed.map((word) => ({ text: word.text, chords: [] as string[] }));
    const trailingChords: string[] = [];
    const held = chords.findLast((chord) => chord.start_sec < line.time && chord.end_sec > line.time);
    if (held && held.symbol !== "N.C.") {
      if (words.length) words[0].chords.push(held.symbol);
      else trailingChords.push(held.symbol);
    }
    while (cursor < events.length && events[cursor].start_sec < end) {
      const chord = events[cursor++];
      if (chord.end_sec <= line.time) continue;
      if (!timed.length) { trailingChords.push(chord.symbol); continue; }
      // A change belongs to the word already sounding at its timestamp.
      let target = 0;
      for (let i = 1; i < timed.length && timed[i].time <= chord.start_sec; i++) target = i;
      if (words[target].chords.at(-1) !== chord.symbol) words[target].chords.push(chord.symbol);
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
