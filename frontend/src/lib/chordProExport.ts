import type { ChordEvent } from "@/types/analysis";

export interface ChordProLine {
  time: number;
  text: string;
  section?: string;
  words?: { time: number; text: string }[];
}

function safeDirective(value: string) {
  return value.replace(/[{}\r\n]/g, " ").trim();
}

function chordToken(symbol: string) {
  return `[${symbol.replace(/[\[\]\r\n]/g, "")}]`;
}

export function renderChordPro(title: string, capo: number, lines: ChordProLine[], chords: ChordEvent[]) {
  const output = [`{title: ${safeDirective(title) || "Untitled"}}`];
  if (capo > 0) output.push(`{capo: ${Math.min(12, Math.max(0, Math.floor(capo)))}}`);
  output.push("");

  if (!lines.length) {
    for (let index = 0; index < chords.length; index += 8) {
      output.push(chords.slice(index, index + 8).filter((chord) => chord.symbol !== "N.C.")
        .map((chord) => chordToken(chord.symbol)).join(" "));
    }
    return output.join("\n").trimEnd() + "\n";
  }

  let previousSection = "";
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const nextTime = lines[index + 1]?.time ?? Infinity;
    if (line.section && line.section !== previousSection) {
      output.push(`{comment: ${safeDirective(line.section)}}`);
      previousSection = line.section;
    }
    const activeBeforeLine = chords.filter((chord) => chord.symbol !== "N.C." && chord.start_sec < line.time && chord.end_sec > line.time).slice(-1);
    const active = [...activeBeforeLine, ...chords.filter((chord) => chord.symbol !== "N.C." &&
      chord.start_sec >= line.time && chord.start_sec < nextTime)];
    const insertions = new Map<number, string[]>();
    const trailing: string[] = [];
    for (const chord of active) {
      if (!line.words?.length) {
        const list = insertions.get(0) ?? [];
        list.push(chord.symbol);
        insertions.set(0, list);
        continue;
      }
      let word = line.words.findIndex((item) => item.time >= chord.start_sec);
      if (word < 0 && chord.start_sec <= line.words[0].time) word = 0;
      if (word < 0) trailing.push(chord.symbol);
      else {
        const list = insertions.get(word) ?? [];
        list.push(chord.symbol);
        insertions.set(word, list);
      }
    }
    const text = line.words?.length
      ? line.words.map((word, wordIndex) => (insertions.get(wordIndex) ?? []).map(chordToken).join("") + word.text).join("")
      : (insertions.get(0) ?? []).map(chordToken).join("") + line.text;
    output.push(text + trailing.map(chordToken).join(""));
    if (line.section && lines[index + 1]?.section !== line.section) output.push("");
  }
  return output.join("\n").trimEnd() + "\n";
}
