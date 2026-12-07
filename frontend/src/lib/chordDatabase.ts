/**
 * GUITAR CHORD MASTER DATABASE (TypeScript / Next.js SSR-safe)
 * Standard tuning: E A D G B e (6 -> 1)
 */

export const NOTES = [
  "C", "C#", "D", "Eb",
  "E", "F", "F#", "G",
  "Ab", "A", "Bb", "B",
] as const;

export const NOTE_VALUES: Record<string, number> = {
  C: 0, "B#": 0,
  "C#": 1, Db: 1,
  D: 2,
  "D#": 3, Eb: 3,
  E: 4, Fb: 4,
  F: 5, "E#": 5,
  "F#": 6, Gb: 6,
  G: 7,
  "G#": 8, Ab: 8,
  A: 9,
  "A#": 10, Bb: 10,
  B: 11, Cb: 11,
};

export const TUNING = [4, 9, 2, 7, 11, 4];
export const STRING_NAMES = ["E", "A", "D", "G", "B", "e"];

export interface ChordTypeDef {
  name: string;
  intervals: number[];
}

export const CHORD_TYPES: Record<string, ChordTypeDef> = {
  "": { name: "Major", intervals: [0, 4, 7] },
  m: { name: "Minor", intervals: [0, 3, 7] },
  "7": { name: "Dominant 7th", intervals: [0, 4, 7, 10] },
  m7: { name: "Minor 7th", intervals: [0, 3, 7, 10] },
  maj7: { name: "Major 7th", intervals: [0, 4, 7, 11] },
  sus2: { name: "Suspended 2nd", intervals: [0, 2, 7] },
  sus4: { name: "Suspended 4th", intervals: [0, 5, 7] },
  add9: { name: "Added 9th", intervals: [0, 2, 4, 7] },
  "6": { name: "Major 6th", intervals: [0, 4, 7, 9] },
  m6: { name: "Minor 6th", intervals: [0, 3, 7, 9] },
  dim: { name: "Diminished", intervals: [0, 3, 6] },
  dim7: { name: "Diminished 7th", intervals: [0, 3, 6, 9] },
  aug: { name: "Augmented", intervals: [0, 4, 8] },
  m7b5: { name: "Half-diminished", intervals: [0, 3, 6, 10] },
  "7sus4": { name: "Dominant 7 suspended 4th", intervals: [0, 5, 7, 10] },
  "5": { name: "Power chord", intervals: [0, 7] },
  "9": { name: "Dominant 9th", intervals: [0, 2, 4, 7, 10] },
  m9: { name: "Minor 9th", intervals: [0, 2, 3, 7, 10] },
  maj9: { name: "Major 9th", intervals: [0, 2, 4, 7, 11] },
  "7b9": { name: "Dominant 7 flat 9", intervals: [0, 1, 4, 7, 10] },
  "7#9": { name: "Dominant 7 sharp 9", intervals: [0, 3, 4, 7, 10] },
  "11": { name: "Dominant 11th", intervals: [0, 2, 4, 5, 7, 10] },
  "13": { name: "Dominant 13th", intervals: [0, 2, 4, 5, 7, 9, 10] },
};

const OPEN_SHAPES: [string, string, string][] = [
  // MAJOR
  ["A", "x02220", "001230"],
  ["C", "x32010", "032010"],
  ["D", "xx0232", "000132"],
  ["E", "022100", "023100"],
  ["G", "320003", "210003"],
  // MINOR
  ["Am", "x02210", "002310"],
  ["Bm", "x20432", "010432"],
  ["Cm", "x3101x", "041020"],
  ["Dm", "xx0231", "000231"],
  ["Em", "022000", "023000"],
  // DOMINANT 7TH
  ["A7", "x02020", "002030"],
  ["B7", "x21202", "021304"],
  ["C7", "x32310", "032410"],
  ["D7", "xx0212", "000213"],
  ["E7", "020100", "020100"],
  ["G7", "320001", "320001"],
  // MINOR 7TH
  ["Am7", "x02010", "002010"],
  ["Bm7", "x20202", "010203"],
  ["C#m7", "x46600", "013400"],
  ["Dm7", "xx0211", "000211"],
  ["Em7", "020000", "020000"],
  ["F#m7", "2x2220", "201110"],
  // MAJOR 7TH
  ["Amaj7", "x02120", "002130"],
  ["Cmaj7", "x32000", "032000"],
  ["Dmaj7", "xx0222", "000111"],
  ["Emaj7", "021100", "031200"],
  ["Fmaj7", "xx3210", "003210"],
  ["Gmaj7", "320002", "210003"],
  // SUS2
  ["Asus2", "x02200", "002300"],
  ["Csus2", "x30033", "010023"],
  ["Dsus2", "xx0230", "000130"],
  ["Esus2", "024400", "013400"],
  ["Gsus2", "300033", "100023"],
  // SUS4
  ["Asus4", "x02230", "001230"],
  ["Csus4", "x33011", "023011"],
  ["Dsus4", "xx0233", "000123"],
  ["Esus4", "022200", "012300"],
  ["Gsus4", "330013", "230014"],
  // ADD9
  ["Aadd9", "x02420", "001420"],
  ["Cadd9", "x32033", "021034"],
  ["Dadd9", "xx0252", "000141"],
  ["Eadd9", "024100", "024100"],
  ["Gadd9", "320203", "210304"],
  // MAJOR 6TH
  ["A6", "x02222", "001111"],
  ["C6", "x32210", "042310"],
  ["D6", "xx0202", "000102"],
  ["E6", "022120", "023140"],
  ["G6", "320000", "210000"],
  // MINOR 6TH
  ["Am6", "x02212", "002314"],
  ["Dm6", "xx0201", "000201"],
  ["Em6", "022020", "012030"],
  // DIMINISHED
  ["Edim", "0120xx", "012000"],
  ["Adim7", "x01212", "001232"],
  ["Bdim7", "x20101", "020103"],
  // AUGMENTED
  ["Eaug", "032110", "032110"],
  // EXTENDED
  ["E9", "020102", "020103"],
  ["Em9", "020002", "020003"],
  ["Emaj9", "021102", "031204"],
  ["Gmaj9", "320202", "210304"],
  ["E7sus4", "020200", "010300"],
  ["A7sus4", "x02030", "002030"],
  ["E7b9", "020101", "020103"],
  ["E7#9", "020103", "020104"],
  ["E11", "000102", "000102"],
  ["E13", "020120", "020130"],
  // POWER
  ["A5", "x022xx", "002300"],
  ["D5", "xx023x", "000130"],
  ["E5", "022xxx", "023000"],
  // ALTERNATIVE OPEN FINGERINGS
  ["G", "320033", "210034"],
  ["Em", "022000", "012000"],
  ["A", "x02220", "002130"],
  ["Am7", "x02013", "002013"],
];

const E_ROOT_SHAPES: [string, string, string][] = [
  ["", "022100", "134211"],
  ["m", "022000", "134111"],
  ["7", "020100", "131211"],
  ["m7", "020000", "131111"],
  ["maj7", "021100", "143211"],
  ["sus2", "024400", "123411"],
  ["sus4", "022200", "123411"],
  ["add9", "024100", "134211"],
  ["6", "022120", "133241"],
  ["m6", "022020", "133141"],
  ["dim", "0120xx", "123100"],
  ["dim7", "01202x", "123140"],
  ["aug", "032110", "143221"],
  ["m7b5", "0100xx", "121100"],
  ["7sus4", "020200", "131411"],
  ["5", "022xxx", "134000"],
  ["9", "020102", "131214"],
  ["m9", "020002", "131114"],
  ["maj9", "021102", "132214"],
  ["7b9", "020101", "131214"],
  ["7#9", "020103", "131214"],
  ["11", "000102", "111213"],
  ["13", "020120", "131241"],
];

const A_ROOT_SHAPES: [string, string, string][] = [
  ["", "x02220", "012341"],
  ["m", "x02210", "013421"],
  ["7", "x02020", "013141"],
  ["m7", "x02010", "013121"],
  ["maj7", "x02120", "013241"],
  ["sus2", "x02200", "013411"],
  ["sus4", "x02230", "012341"],
  ["add9", "x02420", "012431"],
  ["6", "x02222", "013333"],
  ["m6", "x02212", "013324"],
  ["dim", "x0121x", "012430"],
  ["dim7", "x01212", "012324"],
  ["aug", "x0322x", "014230"],
  ["m7b5", "x0101x", "012130"],
  ["7sus4", "x02030", "013141"],
  ["5", "x022xx", "013400"],
];

const ROOT_FRETS: Record<"E" | "A", Record<string, number>> = {
  E: {
    F: 1, "F#": 2, G: 3, Ab: 4, A: 5, Bb: 6,
    B: 7, C: 8, "C#": 9, D: 10, Eb: 11, E: 12,
  },
  A: {
    Bb: 1, B: 2, C: 3, "C#": 4, D: 5, Eb: 6,
    E: 7, F: 8, "F#": 9, G: 10, Ab: 11, A: 12,
  },
};

const CHORD_ALIASES: Record<string, string> = {
  maj: "", major: "", M: "",
  min: "m", minor: "m", "-": "m",
  dom7: "7", M7: "maj7", min7: "m7", "-7": "m7",
  M9: "maj9", min9: "m9", sus: "sus4",
  "+": "aug", "°": "dim", "°7": "dim7",
  "ø": "m7b5", "ø7": "m7b5", halfdim: "m7b5",
  power: "5",
};

export interface BarreInfo {
  fret: number;
  finger: number;
  fromString: number;
  toString: number;
}

export interface ChordVoicing {
  name: string;
  root: string;
  quality: string;
  fullName: string;
  type: "open" | "barre" | "movable";
  source: string;
  frets: number[];
  fingers: number[];
  barres: BarreInfo[];
  baseFret: number;
  rootFret: number | null;
  notes: (string | null)[];
  theoreticalNotes: string[];
  shapeCode: string;
}

function mod(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

function parseFrets(shape: string): number[] {
  return [...shape].map((f) => (f === "x" ? -1 : Number(f)));
}

function parseFingers(shape: string): number[] {
  return [...shape].map(Number);
}

export function normalizeNote(note: string): string | null {
  const input = note.replace(/♯/g, "#").replace(/♭/g, "b");
  if (!input) return null;
  const normalized = input[0].toUpperCase() + input.slice(1);
  const pitch = NOTE_VALUES[normalized];
  return pitch === undefined ? null : NOTES[pitch];
}

export function parseChordName(chordName: string): { root: string; quality: string; name: string } | null {
  const input = String(chordName)
    .trim()
    .replace(/♯/g, "#")
    .replace(/♭/g, "b")
    .replace(/\s+/g, "");
  const match = input.match(/^([A-Ga-g][#b]?)(.*)$/);
  if (!match) return null;

  const root = normalizeNote(match[1]);
  const quality = Object.hasOwn(CHORD_ALIASES, match[2])
    ? CHORD_ALIASES[match[2]]
    : match[2];

  if (root === null || !Object.hasOwn(CHORD_TYPES, quality)) {
    return null;
  }
  return { root, quality, name: root + quality };
}

function detectBarres(frets: number[], fingers: number[]): BarreInfo[] {
  const barres: BarreInfo[] = [];
  for (let finger = 1; finger <= 4; finger++) {
    const positions: number[] = [];
    fingers.forEach((n, idx) => {
      if (n === finger && frets[idx] > 0) positions.push(idx);
    });
    if (positions.length < 2) continue;
    const fret = frets[positions[0]];
    if (!positions.every((idx) => frets[idx] === fret)) continue;
    const fromString = Math.min(...positions);
    const toString = Math.max(...positions);
    const validSpan = frets.slice(fromString, toString + 1).every((v) => v === -1 || v >= fret);
    if (!validSpan) continue;
    barres.push({ fret, finger, fromString, toString });
  }
  return barres;
}

function getVoicingNotes(frets: number[]): (string | null)[] {
  return frets.map((fret, idx) => {
    if (fret === -1) return null;
    return NOTES[mod(TUNING[idx] + fret, 12)];
  });
}

export function getChordNotes(chordName: string): string[] {
  const parsed = parseChordName(chordName);
  if (!parsed) return [];
  const rootPitch = NOTE_VALUES[parsed.root];
  return CHORD_TYPES[parsed.quality].intervals.map((i) => NOTES[mod(rootPitch + i, 12)]);
}

function createChord(opts: {
  name: string;
  frets: number[];
  fingers: number[];
  source: string;
  rootFret?: number | null;
}): ChordVoicing {
  const parsed = parseChordName(opts.name);
  if (!parsed) throw new Error(`Invalid chord: ${opts.name}`);
  const barres = detectBarres(opts.frets, opts.fingers);
  const positiveFrets = opts.frets.filter((f) => f > 0);
  const baseFret =
    opts.source === "open" ? 1 : positiveFrets.length ? Math.min(...positiveFrets) : 1;
  const type: "open" | "barre" | "movable" =
    opts.source === "open" ? "open" : barres.length > 0 ? "barre" : "movable";

  return {
    name: parsed.name,
    root: parsed.root,
    quality: parsed.quality,
    fullName: `${parsed.root} ${CHORD_TYPES[parsed.quality].name}`,
    type,
    source: opts.source,
    frets: opts.frets,
    fingers: opts.fingers,
    barres,
    baseFret,
    rootFret: opts.rootFret ?? null,
    notes: getVoicingNotes(opts.frets),
    theoreticalNotes: getChordNotes(opts.name),
    shapeCode: opts.frets.map((f) => (f === -1 ? "x" : String(f))).join("-"),
  };
}

function buildAllChords(): { all: ChordVoicing[]; db: Record<string, ChordVoicing[]> } {
  const open = OPEN_SHAPES.map(([name, shape, fingering]) =>
    createChord({
      name,
      frets: parseFrets(shape),
      fingers: parseFingers(fingering),
      source: "open",
    })
  );

  const movable: ChordVoicing[] = [];
  const families: { name: "E" | "A"; shapes: [string, string, string][] }[] = [
    { name: "E", shapes: E_ROOT_SHAPES },
    { name: "A", shapes: A_ROOT_SHAPES },
  ];

  for (const family of families) {
    for (const root of NOTES) {
      const rootFret = ROOT_FRETS[family.name][root];
      for (const [quality, shape, fingering] of family.shapes) {
        const frets = parseFrets(shape).map((f) => (f === -1 ? -1 : rootFret + f));
        movable.push(
          createChord({
            name: root + quality,
            frets,
            fingers: parseFingers(fingering),
            source: `${family.name}-shape`,
            rootFret,
          })
        );
      }
    }
  }

  const all: ChordVoicing[] = [];
  const seen = new Set<string>();
  for (const chord of [...open, ...movable]) {
    const played = new Set(chord.notes.filter((note) => note !== null));
    const optionalIntervals = chord.quality === "13" ? [2, 5, 7] :
      chord.theoreticalNotes.length > 4 ? [7] : [];
    const required = chord.theoreticalNotes.filter((_, index) =>
      !optionalIntervals.includes(CHORD_TYPES[chord.quality].intervals[index]));
    const key = chord.name + ":" + chord.shapeCode;
    if (seen.has(key) || [...played].some((note) => !chord.theoreticalNotes.includes(note))
      || required.some((note) => !played.has(note))) continue;
    seen.add(key);
    all.push(chord);
  }
  const db: Record<string, ChordVoicing[]> = {};
  for (const ch of all) {
    if (!db[ch.name]) db[ch.name] = [];
    db[ch.name].push(ch);
  }
  return { all, db };
}

const { all: ALL_CHORDS, db: CHORD_DATABASE } = buildAllChords();

export function getChord(chordName: string, filter = "all"): ChordVoicing[] {
  const parsed = parseChordName(chordName);
  if (!parsed) return [];
  const variations = CHORD_DATABASE[parsed.name] || [];
  if (filter === "all") return variations;
  return variations.filter((c) => c.type === filter || c.source === filter || (filter === "barre" && c.barres.length > 0));
}

export function transposeChord(chordName: string, semitones: number): string | null {
  const parsed = parseChordName(chordName);
  if (!parsed || !Number.isInteger(semitones)) return null;
  const pitch = NOTE_VALUES[parsed.root];
  return NOTES[mod(pitch + semitones, 12)] + parsed.quality;
}

export function searchChords(query: string): ChordVoicing[] {
  const search = String(query).trim();
  const exact = parseChordName(search);
  if (exact && CHORD_DATABASE[exact.name]) return CHORD_DATABASE[exact.name];
  const term = search.toLowerCase();
  return ALL_CHORDS.filter(
    (c) => c.name.toLowerCase().includes(term) || c.fullName.toLowerCase().includes(term)
  );
}

function escapeSVG(value: unknown): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function renderChordSVG(
  chord: ChordVoicing,
  options: {
    fingerNumbers?: boolean;
    showStringNames?: boolean;
    foreground?: string;
    background?: string;
    accentColor?: string;
    leftHanded?: boolean;
  } = {}
): string {
  const {
    fingerNumbers = true,
    showStringNames = true,
    foreground = "#EAE5DC",
    background = "#141312",
    accentColor = "#D4845A",
    leftHanded = false,
  } = options;

  const ink = escapeSVG(foreground);
  const accent = escapeSVG(accentColor);
  const bg = escapeSVG(background);

  const width = 240;
  const firstX = 45;
  const firstY = 66;
  const stringGap = 30;
  const fretGap = 32;
  const baseFret = chord.baseFret;
  const maxFret = Math.max(...chord.frets);
  const visibleFrets = Math.max(4, maxFret - baseFret + 1);
  const height = firstY + visibleFrets * fretGap + 38;
  const lastY = firstY + visibleFrets * fretGap;
  const lastX = firstX + 5 * stringGap;

  const xPos = (i: number) => firstX + (leftHanded ? 5 - i : i) * stringGap;
  const yPos = (f: number) => firstY + (f - baseFret + 0.5) * fretGap;

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeSVG(chord.fullName)}">
    <rect width="100%" height="100%" fill="${bg}" />
    <text x="${width / 2}" y="24" text-anchor="middle" font-family="Inter, sans-serif" font-size="20" font-weight="bold" fill="${ink}">${escapeSVG(chord.name)}</text>`;

  for (let i = 0; i < 6; i++) {
    const x = xPos(i);
    svg += `<line x1="${x}" y1="${firstY}" x2="${x}" y2="${lastY}" stroke="#45403A" stroke-width="${1.8 - i * 0.15}" />`;
  }

  for (let i = 0; i <= visibleFrets; i++) {
    const y = firstY + fretGap * i;
    const thickness = i === 0 && baseFret === 1 ? 5 : 1.2;
    svg += `<line x1="${firstX}" y1="${y}" x2="${lastX}" y2="${y}" stroke="${i === 0 && baseFret === 1 ? ink : "#2E2B27"}" stroke-width="${thickness}" />`;
  }

  if (baseFret > 1 || chord.type !== "open") {
    svg += `<text x="10" y="${firstY + fretGap / 2 + 4}" font-family="JetBrains Mono, monospace" font-size="11" fill="#968E84">${baseFret}fr</text>`;
  }

  chord.frets.forEach((fret, i) => {
    const x = xPos(i);
    if (fret === -1) {
      svg += `<text x="${x}" y="${firstY - 12}" font-family="JetBrains Mono, monospace" font-size="14" text-anchor="middle" fill="#968E84">×</text>`;
    } else if (fret === 0) {
      svg += `<circle cx="${x}" cy="${firstY - 16}" r="5" stroke="#7A9A7E" fill="none" stroke-width="1.6" />`;
    }
  });

  chord.barres.forEach((b) => {
    const y = yPos(b.fret);
    svg += `<line x1="${xPos(b.fromString)}" y1="${y}" x2="${xPos(b.toString)}" y2="${y}" stroke="${accent}" stroke-width="18" stroke-linecap="round" />`;
  });

  chord.frets.forEach((fret, i) => {
    if (fret <= 0) return;
    const x = xPos(i);
    const y = yPos(fret);
    svg += `<circle cx="${x}" cy="${y}" r="9.5" fill="${accent}" />`;
    if (fingerNumbers && chord.fingers[i]) {
      svg += `<text x="${x}" y="${y + 3.5}" font-family="JetBrains Mono, monospace" font-size="11" font-weight="bold" text-anchor="middle" fill="#141312">${chord.fingers[i]}</text>`;
    }
  });

  if (showStringNames) {
    STRING_NAMES.forEach((name, i) => {
      svg += `<text x="${xPos(i)}" y="${lastY + 20}" font-family="JetBrains Mono, monospace" font-size="11" text-anchor="middle" fill="#968E84">${name}</text>`;
    });
  }

  svg += "</svg>";
  return svg;
}

export function describeVoicing(chord: ChordVoicing): string {
  const fret = chord.barres[0]?.fret ?? chord.baseFret;
  const family = chord.source === "E-shape" || chord.source === "A-shape" ? chord.source + " " : "";
  if (chord.type === "open") return "Open position";
  return family + (chord.barres.length ? "barre" : "shape") + ", fret " + fret;
}
