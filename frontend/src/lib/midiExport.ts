import { CHORD_TYPES, NOTE_VALUES, parseChordName } from "@/lib/chordDatabase";
import type { ChordEvent, NoteEvent } from "@/types/analysis";

interface MidiEvent { tick: number; order: number; data: number[]; }

function variableLength(value: number) {
  let remaining = Math.max(0, Math.floor(value));
  const bytes = [remaining & 0x7f];
  while ((remaining >>= 7) > 0) bytes.unshift((remaining & 0x7f) | 0x80);
  return bytes;
}

function pushMeta(events: MidiEvent[], tick: number, type: number, data: number[], order = 0) {
  events.push({ tick, order, data: [0xff, type, ...variableLength(data.length), ...data] });
}

function addNote(events: MidiEvent[], start: number, end: number, pitch: number, velocity: number, ticksPerSecond: number) {
  if (![start, end, pitch, velocity].every(Number.isFinite) || end <= start || pitch < 0 || pitch > 127) return;
  const on = Math.max(0, Math.round(start * ticksPerSecond));
  const off = Math.max(on + 1, Math.round(end * ticksPerSecond));
  const loudness = Math.max(1, Math.min(127, Math.round(velocity * 127)));
  events.push({ tick: on, order: 3, data: [0x90, Math.round(pitch), loudness] });
  events.push({ tick: off, order: 1, data: [0x80, Math.round(pitch), 0] });
}

function chunk(tag: string, body: number[]) {
  const length = body.length;
  return [...Array.from(tag, (char) => char.charCodeAt(0)),
    (length >>> 24) & 255, (length >>> 16) & 255, (length >>> 8) & 255, length & 255, ...body];
}

export function createMidiFile(title: string, bpm: number, meter: string, chords: ChordEvent[], notes: NoteEvent[]) {
  const safeBpm = Math.max(30, Math.min(300, Number.isFinite(bpm) ? bpm : 120));
  const ticksPerBeat = 480;
  const ticksPerSecond = ticksPerBeat * safeBpm / 60;
  const events: MidiEvent[] = [];
  const name = [...new TextEncoder().encode(title.slice(0, 120))];
  pushMeta(events, 0, 0x03, name, 0);
  const microsPerBeat = Math.round(60_000_000 / safeBpm);
  pushMeta(events, 0, 0x51, [(microsPerBeat >>> 16) & 255, (microsPerBeat >>> 8) & 255, microsPerBeat & 255], 0);
  const [numeratorRaw, denominatorRaw] = meter.split("/").map(Number);
  const numerator = Math.max(1, Math.min(32, Number.isFinite(numeratorRaw) ? numeratorRaw : 4));
  const denominator = Math.max(1, Math.min(8, Math.log2(Number.isFinite(denominatorRaw) && denominatorRaw > 0 ? denominatorRaw : 4)));
  pushMeta(events, 0, 0x58, [numerator, denominator, 24, 8], 0);

  for (const chord of chords) {
    const parsed = parseChordName(chord.symbol);
    const quality = parsed && CHORD_TYPES[parsed.quality];
    if (!parsed || !quality || chord.symbol === "N.C.") continue;
    const text = [...new TextEncoder().encode(chord.symbol)];
    pushMeta(events, Math.max(0, Math.round(chord.start_sec * ticksPerSecond)), 0x01, text, 2);
    for (const interval of quality.intervals) {
      addNote(events, chord.start_sec, chord.end_sec, 48 + NOTE_VALUES[parsed.root] + interval, 0.58, ticksPerSecond);
    }
  }
  for (const note of notes) addNote(events, note.start_sec, note.end_sec, note.midi, note.velocity, ticksPerSecond);

  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const track: number[] = [];
  let previousTick = 0;
  for (const event of events) {
    track.push(...variableLength(event.tick - previousTick), ...event.data);
    previousTick = event.tick;
  }
  track.push(0x00, 0xff, 0x2f, 0x00);
  const header = [..."MThd"].map((char) => char.charCodeAt(0));
  const bytes = [...header, 0, 0, 0, 6, 0, 0, 0, 1, (ticksPerBeat >>> 8) & 255, ticksPerBeat & 255,
    ...chunk("MTrk", track)];
  return new Uint8Array(bytes);
}
