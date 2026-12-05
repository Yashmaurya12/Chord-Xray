export type StemKey = "vocals" | "guitar" | "bass" | "drums" | "other" | "piano";

export type InstrumentMode = "guitar" | "bass";

export interface TrackMeta {
  title: string;
  duration_sec: number;
  sample_rate: number;
  bpm: number;
  time_signature: string;
  suggested_capo: number;
  isolated_guitar?: boolean;
  key?: string | null;
  chroma_key?: string | null;
  chord_key?: string | null;
  key_source?: "chroma" | "chords" | "chroma+chords" | null;
  chord_key_fit?: number | null;
  reference_cents?: number | null;
  tuning_hint?: string | null;
  tuning?: string;
  bass_strings?: number;
  vocabulary?: "basic" | "standard" | "full" | null;
}

export interface StemUrls {
  vocals: string;
  guitar: string;
  bass: string;
  drums: string;
  other?: string | null;
  piano?: string | null;
}

export interface ChordEvent {
  start_sec: number;
  end_sec: number;
  symbol: string;
  fingering_frets: number[]; // [low_E, A, D, G, B, high_e], -1 = muted
  confidence: number;
  raw_confidence?: number | null;
  calibrated_confidence?: number | null;
  verification_residual?: number | null;
  low_confidence?: boolean | null;
  alternatives?: string[];
  bass_note?: string | null;
}

export interface NoteEvent {
  id: string;
  start_sec: number;
  end_sec: number;
  midi: number;
  pitch_name: string;
  string: number; // 1..6 for guitar, 1..5 for bass
  fret: number;   // 0..24
  velocity: number;
  confidence?: number | null;
  technique?: string | null;
}

export interface NotesByInstrument {
  guitar: NoteEvent[];
  bass: NoteEvent[];
  guitar_rhythm?: NoteEvent[] | null;
}

export interface TrackAnalysis {
  track_id: string;
  meta: TrackMeta;
  stems: StemUrls;
  beats: number[];
  chords: ChordEvent[];
  notes: NotesByInstrument;
  bar_boundaries?: number[];
  arrangement?: {
    key: string;
    capo: number;
    loop_length_bars: number;
    progression: { bar: number; chord: string; shape: string }[];
    unique_chords: string[];
    strumming: { pattern: string; feel: string; note: string };
    sections: { name: string; progression: string[]; confidence?: number; low_confidence?: boolean; repeat_fit?: number; loop_length_bars?: number }[];
    confidence: number;
    notes: string;
    repeat_starts: number[];
    change_boundaries?: number[];
    beats_per_change?: number;
    section_occurrences?: number[][];
    section_ranges?: number[][];
    bar_chords: string[];
    low_confidence?: boolean;
  } | null;
}

export interface IngestResponse {
  track_id: string;
  job_id: string;
  status: "queued" | "processing" | "completed" | "failed";
  cached: boolean;
}

export interface JobStatusResponse {
  job_id: string;
  track_id: string;
  status: "queued" | "processing" | "completed" | "failed" | "cancelled";
  progress: number;
  stage: string;
  error: string | null;
  analysis_url: string | null;
  eta_seconds?: number | null;
  preview_url?: string | null;
}

export interface StemMixerState {
  gain: number;   // 0.0 .. 1.5
  muted: boolean;
  solo: boolean;
}

export type MixerMap = Record<StemKey, StemMixerState>;

export interface LoopRegion {
  enabled: boolean;
  startSec: number | null;
  endSec: number | null;
}
