import { getChord, parseChordName, transposeChord } from "./chordDatabase";
import type { ChordEvent } from "@/types/analysis";

const PRACTICE_PATTERN = "D - D U - U D U";

export function analyzePracticeLoop(chords: ChordEvent[], bpm: number, meter: string, beats: number[], duration: number) {
  const [numerator, denominator] = meter.split("/").map(Number);
  const beatsPerBar = numerator > 0 && denominator === 4 ? numerator : 4;
  const beatDuration = 60 / (bpm > 0 ? bpm : 120);
  const origin = beats[0] ?? 0;
  const barDuration = beatsPerBar * beatDuration;
  const repetitions = new Map<string, number[]>();
  const lastBeat = Math.max(0, beats.length - 1);
  const boundary = (index: number) => {
    const beatIndex = index * beatsPerBar;
    return beats[beatIndex] ?? (beats[lastBeat] ?? origin) + (beatIndex - lastBeat) * beatDuration;
  };
  const count = Math.min(2000, Math.ceil(beats.length / beatsPerBar) +
    Math.max(0, Math.ceil((duration - (beats[lastBeat] ?? origin)) / barDuration)));
  const usable = chords.flatMap((event) => {
    const parsed = parseChordName(event.symbol);
    return parsed ? [{ ...event, symbol: parsed.name }] : [];
  });
  for (const chord of usable) {
    if (chord.end_sec - chord.start_sec < beatDuration * 0.85) continue;
    const starts = repetitions.get(chord.symbol) ?? [];
    if (!starts.length || chord.start_sec - starts[starts.length - 1] >= barDuration * 0.9) {
      starts.push(chord.start_sec);
      repetitions.set(chord.symbol, starts);
    }
  }
  const observed = new Set(usable.filter((chord) => chord.confidence >= 0.6 &&
    chord.end_sec - chord.start_sec >= beatDuration * 0.85).map((chord) => chord.symbol));
  const bars = Array.from({ length: count }, (_, index) => {
    const start = boundary(index);
    const end = Math.min(duration, boundary(index + 1));
    const scores = new Map<string, number>();
    for (const chord of usable) {
      const overlap = Math.min(end, chord.end_sec) - Math.max(start, chord.start_sec);
      if (overlap <= 0 || chord.end_sec - chord.start_sec < beatDuration * 0.85) continue;
      if (chord.confidence < 0.6 && (repetitions.get(chord.symbol)?.length ?? 0) < 3) continue;
      const base = chord.symbol.replace(/(?:maj7|m7|add9)$/, (suffix) => suffix === "m7" ? "m" : "");
      const symbol = observed.has(base) ? base : chord.symbol;
      scores.set(symbol, (scores.get(symbol) ?? 0) + overlap * chord.confidence);
    }
    const top = [...scores].sort((a, b) => b[1] - a[1])[0];
    return { start, end, symbol: top && top[1] >= (end - start) * 0.28 ? top[0] : "" };
  }).filter((bar) => bar.end > bar.start);
  const analyzed = bars.filter((bar) => bar.symbol).length;

  function detect(from: number, to: number) {
    let best: { start: number; length: number; hits: number[]; coverage: number } | undefined;
    for (let length = 1; length <= Math.min(12, (to - from) / 2); length++) {
      const patterns = new Map<string, number[]>();
      for (let start = from; start + length <= to; start++) {
        const symbols = bars.slice(start, start + length).map((bar) => bar.symbol);
        if (symbols.some((symbol) => !symbol) || new Set(symbols).size > 5) continue;
        const key = symbols.join("|");
        const hits = patterns.get(key) ?? [];
        if (!hits.length || start >= hits[hits.length - 1] + length) hits.push(start);
        patterns.set(key, hits);
      }
      for (const hits of patterns.values()) {
        if (hits.length < 2) continue;
        const coverage = length * hits.length / Math.max(1, to - from);
        if (coverage < (length === 1 ? 0.55 : 0.35)) continue;
        if (!best || coverage > best.coverage + 0.05 ||
          (Math.abs(coverage - best.coverage) <= 0.05 && length < best.length)) {
          best = { start: hits[0], length, hits, coverage };
        }
      }
    }
    return best;
  }

  const main = detect(0, bars.length);
  const mainBars = main ? bars.slice(main.start, main.start + main.length) : [];
  const unique = [...new Set(mainBars.map((bar) => bar.symbol))];
  const covered = new Set(main?.hits.flatMap((index) =>
    Array.from({ length: main.length }, (_, offset) => index + offset)));
  const sections: { name: string; progression: string[]; start: number; end: number }[] = [];
  if (main) sections.push({ name: "Main loop", progression: mainBars.map((bar) => bar.symbol),
    start: mainBars[0].start, end: mainBars[mainBars.length - 1].end });
  for (let start = 0; main && start < bars.length;) {
    if (covered.has(start)) { start++; continue; }
    let end = start + 1;
    while (end < bars.length && !covered.has(end)) end++;
    const section = detect(start, end);
    if (section && section.coverage >= 0.5) {
      const sequence = bars.slice(section.start, section.start + section.length);
      const progression = sequence.map((bar) => bar.symbol);
      const distinct = new Set([...unique, ...progression]);
      if (distinct.size <= 5 && !sections.some((item) => item.progression.join("|") === progression.join("|"))) {
        for (const symbol of progression) if (!unique.includes(symbol)) unique.push(symbol);
        sections.push({ name: "Alternate loop " + sections.length, progression,
          start: sequence[0].start, end: sequence[sequence.length - 1].end });
      }
    }
    start = end;
  }

  const capo = Array.from({ length: 8 }, (_, fret) => ({
    fret, cost: unique.reduce((sum, chord) => {
      const shapes = getChord(transposeChord(chord, -fret) ?? chord);
      const cost = shapes.length ? Math.min(...shapes.map((shape) =>
        shape.type === "open" ? 0 : 3 + shape.baseFret / 4)) : 30;
      return sum + cost;
    }, 0) + fret * 0.05,
  })).sort((a, b) => a.cost - b.cost)[0].fret;
  const progression = mainBars.map((entry, index) => ({
    bar: index + 1, chord: entry.symbol, shape: transposeChord(entry.symbol, -capo) ?? entry.symbol,
  }));
  const pattern = beatsPerBar === 4 ? PRACTICE_PATTERN : Array(beatsPerBar).fill("D -").join(" ");
  return {
    capo,
    progression,
    loop_length_bars: progression.length,
    unique_chords: unique,
    strumming: {
      pattern: mainBars.map(() => pattern).join("\n"),
      feel: "Straight eighths",
      note: "Suggested practice pattern. Stroke direction is not transcribed from the recording.",
    },
    sections,
    confidence: main ? Math.min(0.92, main.coverage * 0.8 + analyzed / Math.max(1, bars.length) * 0.12) : 0,
    notes: main
      ? "Uses the strongest chord in each estimated bar, counted from the first detected beat. Brief changes and isolated low-confidence guesses were skipped. Extensions were reduced only when the simpler chord was also detected."
      : "Too little consistent evidence for a repeating loop of five or fewer chord names.",
  };
}
