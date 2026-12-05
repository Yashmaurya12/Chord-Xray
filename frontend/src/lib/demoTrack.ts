import { NoteEvent, TrackAnalysis } from "@/types/analysis";

function encodeWav(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true); // PCM
  view.setUint16(20, 1, true); // Linear PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeString(36, "data");
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Blob([view], { type: "audio/wav" });
}

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Synthesizes 4 phase-locked WAV stems (vocals, guitar, bass, drums) for a
 * 17.45s 110 BPM G - Em - C - D progression so the studio works offline out-of-the-box.
 */
export function buildBundledDemo(): TrackAnalysis {
  const sampleRate = 22050;
  const bpm = 110;
  const beatSec = 60 / bpm; // ~0.54545s
  const totalBeats = 32; // 8 bars of 4/4
  const durationSec = Number((totalBeats * beatSec).toFixed(2));
  const totalSamples = Math.floor(durationSec * sampleRate);

  const vocals = new Float32Array(totalSamples);
  const guitar = new Float32Array(totalSamples);
  const bass = new Float32Array(totalSamples);
  const drums = new Float32Array(totalSamples);

  const beats: number[] = [];
  for (let i = 0; i < totalBeats; i++) {
    beats.push(Number((i * beatSec).toFixed(3)));
  }

  // Progression: G (0-4), Em (4-8), C (8-12), D (12-16) repeated twice
  const barChords = [
    {
      symbol: "G",
      frets: [3, 2, 0, 0, 0, 3],
      bassMidi: 43,
      arp: [43, 47, 50, 55, 59, 67, 59, 55],
      str: [6, 5, 4, 3, 2, 1, 2, 3],
      fret: [3, 2, 0, 0, 0, 3, 0, 0],
      lead: 67,
    },
    {
      symbol: "Em",
      frets: [0, 2, 2, 0, 0, 0],
      bassMidi: 40,
      arp: [40, 47, 52, 55, 59, 64, 59, 55],
      str: [6, 5, 4, 3, 2, 1, 2, 3],
      fret: [0, 2, 2, 0, 0, 0, 0, 0],
      lead: 64,
    },
    {
      symbol: "C",
      frets: [-1, 3, 2, 0, 1, 0],
      bassMidi: 36,
      arp: [48, 52, 55, 60, 64, 60, 55, 52],
      str: [5, 4, 3, 2, 1, 2, 3, 4],
      fret: [3, 2, 0, 1, 0, 1, 0, 2],
      lead: 60,
    },
    {
      symbol: "D",
      frets: [-1, -1, 0, 2, 3, 2],
      bassMidi: 38,
      arp: [50, 57, 62, 66, 62, 57, 62, 66],
      str: [4, 3, 2, 1, 2, 3, 2, 1],
      fret: [0, 2, 3, 2, 3, 2, 3, 2],
      lead: 62,
    },
  ];

  const chords = [];
  const guitarNotes: NoteEvent[] = [];
  const bassNotes: NoteEvent[] = [];
  let gIdx = 1;
  let bIdx = 1;

  for (let bar = 0; bar < 8; bar++) {
    const c = barChords[bar % 4];
    const barStart = bar * 4 * beatSec;
    const barEnd = Math.min(durationSec, (bar + 1) * 4 * beatSec);

    chords.push({
      start_sec: Number(barStart.toFixed(3)),
      end_sec: Number(barEnd.toFixed(3)),
      symbol: c.symbol,
      fingering_frets: c.frets,
      confidence: 0.94,
    });

    // Guitar arpeggio (8 eighth notes per bar)
    for (let step = 0; step < 8; step++) {
      const tStart = barStart + step * (beatSec / 2);
      const tEnd = Math.min(durationSec, tStart + beatSec * 0.45);
      const midi = c.arp[step];
      const freq = midiToFreq(midi);

      guitarNotes.push({
        id: `n_${String(gIdx++).padStart(3, "0")}`,
        start_sec: Number(tStart.toFixed(3)),
        end_sec: Number(tEnd.toFixed(3)),
        midi,
        pitch_name: `${["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][midi % 12]}${Math.floor(midi / 12) - 1}`,
        string: c.str[step],
        fret: c.fret[step],
        velocity: step % 2 === 0 ? 0.85 : 0.72,
      });

      const s0 = Math.floor(tStart * sampleRate);
      const s1 = Math.min(totalSamples, Math.floor((tEnd + 0.12) * sampleRate));
      for (let s = s0; s < s1; s++) {
        const dt = (s - s0) / sampleRate;
        const env = Math.exp(-dt * 7.5) * Math.min(1, dt * 80);
        const tone =
          0.6 * Math.sin(2 * Math.PI * freq * dt) +
          0.25 * Math.sin(4 * Math.PI * freq * dt) +
          0.1 * Math.sin(6 * Math.PI * freq * dt);
        guitar[s] += tone * env * 0.28;
      }
    }

    // Bass root + fifth (2 half-notes per bar)
    for (let half = 0; half < 2; half++) {
      const tStart = barStart + half * 2 * beatSec;
      const tEnd = Math.min(durationSec, tStart + beatSec * 1.75);
      const midi = half === 0 ? c.bassMidi : c.bassMidi + 7;
      const freq = midiToFreq(midi);
      const bassString = midi >= 38 ? 2 : midi >= 33 ? 3 : 4;
      const openMidi = bassString === 2 ? 38 : bassString === 3 ? 33 : 28;

      bassNotes.push({
        id: `b_${String(bIdx++).padStart(3, "0")}`,
        start_sec: Number(tStart.toFixed(3)),
        end_sec: Number(tEnd.toFixed(3)),
        midi,
        pitch_name: `${["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][midi % 12]}${Math.floor(midi / 12) - 1}`,
        string: bassString,
        fret: Math.max(0, midi - openMidi),
        velocity: 0.9,
      });

      const s0 = Math.floor(tStart * sampleRate);
      const s1 = Math.min(totalSamples, Math.floor(tEnd * sampleRate));
      for (let s = s0; s < s1; s++) {
        const dt = (s - s0) / sampleRate;
        const env = Math.exp(-dt * 3.0) * Math.min(1, dt * 60);
        bass[s] +=
          (0.75 * Math.sin(2 * Math.PI * freq * dt) +
            0.2 * Math.sin(4 * Math.PI * freq * dt)) *
          env *
          0.38;
      }
    }

    // Warm vocal/pad melody
    const vStart = barStart;
    const vEnd = Math.min(durationSec, barStart + 3.6 * beatSec);
    const vFreq = midiToFreq(c.lead + 12);
    const vs0 = Math.floor(vStart * sampleRate);
    const vs1 = Math.min(totalSamples, Math.floor(vEnd * sampleRate));
    for (let s = vs0; s < vs1; s++) {
      const dt = (s - vs0) / sampleRate;
      const env = Math.min(1, dt * 6) * Math.min(1, (vEnd - vStart - dt) * 4);
      const vibrato = 1 + 0.004 * Math.sin(2 * Math.PI * 5.2 * dt);
      vocals[s] += Math.sin(2 * Math.PI * vFreq * vibrato * dt) * env * 0.16;
    }
  }

  // Drums: Kick on 1 & 3, Snare on 2 & 4, Hi-hat on 8ths
  for (let b = 0; b < totalBeats; b++) {
    const tBeat = b * beatSec;
    const s0 = Math.floor(tBeat * sampleRate);
    const isKick = b % 2 === 0;

    if (isKick) {
      const len = Math.min(totalSamples - s0, Math.floor(0.18 * sampleRate));
      for (let i = 0; i < len; i++) {
        const dt = i / sampleRate;
        const f = 120 * Math.exp(-dt * 18) + 48;
        drums[s0 + i] += Math.sin(2 * Math.PI * f * dt) * Math.exp(-dt * 14) * 0.45;
      }
    } else {
      const len = Math.min(totalSamples - s0, Math.floor(0.14 * sampleRate));
      for (let i = 0; i < len; i++) {
        const dt = i / sampleRate;
        const noise = (Math.sin(i * 12.9898) * 43758.5453) % 1;
        drums[s0 + i] +=
          (noise * 0.6 + Math.sin(2 * Math.PI * 190 * dt) * 0.4) *
          Math.exp(-dt * 22) *
          0.32;
      }
    }
  }

  const vocalsUrl = URL.createObjectURL(encodeWav(vocals, sampleRate));
  const guitarUrl = URL.createObjectURL(encodeWav(guitar, sampleRate));
  const bassUrl = URL.createObjectURL(encodeWav(bass, sampleRate));
  const drumsUrl = URL.createObjectURL(encodeWav(drums, sampleRate));

  return {
    track_id: "demo",
    meta: {
      title: "Warm Analog Groove (Demo)",
      duration_sec: durationSec,
      sample_rate: sampleRate,
      bpm,
      time_signature: "4/4",
      suggested_capo: 0,
    },
    stems: {
      vocals: vocalsUrl,
      guitar: guitarUrl,
      bass: bassUrl,
      drums: drumsUrl,
    },
    beats,
    chords,
    notes: {
      guitar: guitarNotes,
      bass: bassNotes,
    },
  };
}
