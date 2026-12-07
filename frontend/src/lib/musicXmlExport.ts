import { parseChordName } from "@/lib/chordDatabase";
import type { ChordProLine } from "@/lib/chordProExport";
import type { ChordEvent } from "@/types/analysis";

function xml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function rootMarkup(root: string) {
  const letter = root[0]?.toUpperCase() ?? "C";
  const accidental = root.slice(1);
  const alter = accidental === "#" ? "<root-alter>1</root-alter>" : accidental === "b" ? "<root-alter>-1</root-alter>" : "";
  return `<root><root-step>${letter}</root-step>${alter}</root>`;
}

function kindFor(quality: string) {
  const kinds: Record<string, string> = {
    "": "major", m: "minor", "7": "dominant", m7: "minor-seventh", maj7: "major-seventh",
    dim: "diminished", aug: "augmented", sus2: "suspended-second", sus4: "suspended-fourth",
    add9: "other", "6": "major-sixth", m6: "minor-sixth", dim7: "diminished-seventh",
  };
  return kinds[quality] ?? "other";
}

interface TimedXml { offset: number; order: number; xml: string; }

export function renderMusicXML(title: string, bpm: number, meter: string, capo: number,
  barBoundaries: number[], duration: number, chords: ChordEvent[], lines: ChordProLine[]) {
  const safeDuration = Math.max(0, Number.isFinite(duration) ? duration : 0);
  const edges = [...new Set([0, safeDuration, ...barBoundaries.filter((edge) => Number.isFinite(edge) && edge >= 0 && edge <= safeDuration)])]
    .sort((a, b) => a - b);
  if (edges.length < 2) edges.push(Math.max(1, ...chords.map((chord) => chord.end_sec)));
  const tempo = Math.max(30, Math.min(300, Number.isFinite(bpm) ? bpm : 120));
  const divisions = 480;
  const [beatsRaw, beatTypeRaw] = meter.split("/").map(Number);
  const beatsPerBar = Math.max(1, Math.min(32, Number.isFinite(beatsRaw) ? beatsRaw : 4));
  const beatType = Math.max(1, Math.min(32, Number.isFinite(beatTypeRaw) ? beatTypeRaw : 4));
  const xmlMeasures = edges.slice(0, -1).map((measureStart, index) => {
    const measureEnd = edges[index + 1];
    const measureTicksPerSecond = divisions * tempo / 60;
    const events: TimedXml[] = [];
    if (index === 0 && capo > 0) events.push({ offset: 0, order: 0,
      xml: `<direction><direction-type><words>Capo ${Math.floor(capo)}</words></direction-type></direction>` });

    const chordsStarting = chords.filter((chord) => chord.symbol !== "N.C." && chord.start_sec >= measureStart && chord.start_sec < measureEnd);
    const chordEvents = [...chords.filter((chord) => chord.symbol !== "N.C." && chord.start_sec < measureStart && chord.end_sec > measureStart).slice(-1), ...chordsStarting];
    for (const chord of chordEvents) {
      const parsed = parseChordName(chord.symbol);
      if (!parsed) continue;
      const offset = Math.max(0, Math.round((Math.max(measureStart, chord.start_sec) - measureStart) * measureTicksPerSecond));
      const kind = kindFor(parsed.quality);
      const harmony = `<harmony>${rootMarkup(parsed.root)}<kind text="${xml(chord.symbol)}">${kind}</kind>${offset ? `<offset>${offset}</offset>` : ""}</harmony>`;
      events.push({ offset, order: 1, xml: harmony });
    }

    for (const line of lines.filter((item) => item.time >= measureStart && item.time < measureEnd)) {
      const lyricEvents = line.words?.length ? line.words : [{ time: line.time, text: line.text }];
      for (const lyric of lyricEvents) {
        if (!lyric.text.trim()) continue;
        const offset = Math.max(0, Math.round((lyric.time - measureStart) * measureTicksPerSecond));
        events.push({ offset, order: 2,
          xml: `<direction><direction-type><words>${xml(lyric.text.trim())}</words></direction-type>${offset ? `<offset>${offset}</offset>` : ""}</direction>` });
      }
    }

    events.sort((a, b) => a.offset - b.offset || a.order - b.order);
    const attributes = index === 0 ? `<attributes><divisions>${divisions}</divisions><time><beats>${beatsPerBar}</beats><beat-type>${beatType}</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>` : "";
    return `<measure number="${index + 1}">${attributes}${events.map((event) => event.xml).join("")}</measure>`;
  }).join("");

  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<score-partwise version="4.0"><work><work-title>${xml(title)}</work-title></work><identification><encoding><software>Chord X-Ray</software></encoding></identification><part-list><score-part id="P1"><part-name>Lead Sheet</part-name></score-part></part-list><part id="P1">${xmlMeasures}</part></score-partwise>`;
}
