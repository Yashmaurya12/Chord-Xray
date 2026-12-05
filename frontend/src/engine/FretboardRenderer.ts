import { ChordEvent, InstrumentMode, LoopRegion, NoteEvent } from "@/types/analysis";

export interface FretboardRenderParams {
  currentTimeSec: number;
  instrument: InstrumentMode;
  notes: NoteEvent[];
  beats: number[];
  chords: ChordEvent[];
  loop: LoopRegion;
  pixelsPerSecond?: number;
}

const GUITAR_LABELS = ["e", "B", "G", "D", "A", "E"]; // string 1..6 top-to-bottom
const BASS_LABELS = ["G", "D", "A", "E"]; // string 1..4 top-to-bottom

const COLORS = {
  bg: "#141312",
  laneAlt: "#171514",
  panel: "#1C1A18",
  border: "#2E2B27",
  ink: "#EAE5DC",
  muted: "#968E84",
  terracotta: "#D4845A",
  sage: "#7A9A7E",
};

/**
 * High-DPI 60fps HTML5 Canvas renderer for the scrolling fretboard.
 * Strictly adheres to the Warm Analog Studio palette with crisp hairlines
 * and zero neon gradients or blur filters.
 */
export class FretboardRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private width = 0;
  private height = 0;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Could not acquire 2D canvas context");
    }
    this.ctx = context;
    this.resize();
  }

  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.width = Math.max(300, rect.width);
    this.height = Math.max(200, rect.height);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  render(params: FretboardRenderParams): void {
    const {
      currentTimeSec,
      instrument,
      notes,
      beats,
      chords,
      loop,
      pixelsPerSecond = 170,
    } = params;

    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const playheadX = Math.min(160, Math.max(96, w * 0.16));
    const topPad = 38;
    const bottomPad = 16;
    const boardHeight = h - topPad - bottomPad;

    const labels = instrument === "guitar" ? GUITAR_LABELS : BASS_LABELS;
    const stringCount = labels.length;
    const laneHeight = boardHeight / stringCount;

    // 1. Background
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle alternating string lanes
    for (let i = 0; i < stringCount; i++) {
      if (i % 2 === 1) {
        ctx.fillStyle = COLORS.laneAlt;
        ctx.fillRect(0, topPad + i * laneHeight, w, laneHeight);
      }
    }

    // 2. A-B Loop region overlay (Sage Moss)
    const minVisibleSec = currentTimeSec - playheadX / pixelsPerSecond - 0.5;
    const maxVisibleSec = currentTimeSec + (w - playheadX) / pixelsPerSecond + 0.5;

    if (loop.startSec !== null && loop.endSec !== null && loop.endSec > loop.startSec) {
      const x1 = playheadX + (loop.startSec - currentTimeSec) * pixelsPerSecond;
      const x2 = playheadX + (loop.endSec - currentTimeSec) * pixelsPerSecond;
      const clampX1 = Math.max(44, x1);
      const clampX2 = Math.min(w, x2);
      if (clampX2 > clampX1) {
        ctx.fillStyle = loop.enabled
          ? "rgba(122, 154, 126, 0.12)"
          : "rgba(122, 154, 126, 0.05)";
        ctx.fillRect(clampX1, topPad, clampX2 - clampX1, boardHeight);
      }
    }

    // 3. Beat grid lines
    ctx.lineWidth = 1;
    for (let i = 0; i < beats.length; i++) {
      const b = beats[i];
      if (b < minVisibleSec) continue;
      if (b > maxVisibleSec) break;
      const x = Math.round(playheadX + (b - currentTimeSec) * pixelsPerSecond) + 0.5;
      if (x < 44) continue;
      const isDownbeat = i % 4 === 0;
      ctx.strokeStyle = isDownbeat ? "#3B3731" : COLORS.border;
      ctx.beginPath();
      ctx.moveTo(x, topPad);
      ctx.lineTo(x, h - bottomPad);
      ctx.stroke();

      if (isDownbeat) {
        ctx.fillStyle = COLORS.muted;
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = "left";
        ctx.fillText(`${Math.floor(i / 4) + 1}`, x + 4, topPad - 8);
      }
    }

    // 4. Chord boundary markers in top header strip
    for (let i = 0; i < chords.length; i++) {
      const ch = chords[i];
      if (ch.end_sec < minVisibleSec) continue;
      if (ch.start_sec > maxVisibleSec) break;
      const x = Math.round(playheadX + (ch.start_sec - currentTimeSec) * pixelsPerSecond);
      if (x >= 44 && x <= w - 30) {
        ctx.fillStyle = "#EAE5DC";
        ctx.font = '600 13px "Inter", sans-serif';
        ctx.textAlign = "left";
        const endX = playheadX + (ch.end_sec - currentTimeSec) * pixelsPerSecond;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, 0, Math.max(0, Math.min(w, endX) - x), 23);
        ctx.clip();
        ctx.fillText(ch.symbol, x + 2, 16);
        ctx.restore();
      }
    }

    // 5. Physical strings (1px hairlines, thicker for lower strings)
    for (let i = 0; i < stringCount; i++) {
      const y = Math.round(topPad + (i + 0.5) * laneHeight) + 0.5;
      ctx.strokeStyle = "#36322D";
      ctx.lineWidth = 1 + (i / stringCount) * 1.1;
      ctx.beginPath();
      ctx.moveTo(44, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // 6. Notes (with sustain tail + tactile fret pill)
    const pillH = Math.min(26, Math.max(18, laneHeight * 0.62));
    const pillW = 28;

    for (let i = 0; i < notes.length; i++) {
      const note = notes[i];
      if (note.end_sec < minVisibleSec) continue;
      if (note.start_sec > maxVisibleSec) break;
      if (note.string < 1 || note.string > stringCount) continue;

      const xStart = playheadX + (note.start_sec - currentTimeSec) * pixelsPerSecond;
      const xEnd = playheadX + (note.end_sec - currentTimeSec) * pixelsPerSecond;
      const yCenter = topPad + (note.string - 0.5) * laneHeight;

      const isActive = currentTimeSec >= note.start_sec && currentTimeSec <= note.end_sec;
      const isPast = currentTimeSec > note.end_sec;

      // Sustain tail bar
      const tailW = Math.max(0, xEnd - xStart - pillW * 0.4);
      if (tailW > 2) {
        ctx.fillStyle = isActive
          ? "rgba(212, 132, 90, 0.35)"
          : isPast
          ? "rgba(150, 142, 132, 0.14)"
          : "rgba(234, 229, 220, 0.14)";
        ctx.fillRect(xStart, yCenter - 3, tailW + pillW * 0.4, 6);
      }

      // Fret pill
      const pillX = xStart - pillW / 2;
      const pillY = yCenter - pillH / 2;

      if (pillX + pillW < 44) continue;

      ctx.fillStyle = isActive
        ? COLORS.terracotta
        : isPast
        ? "#191715"
        : COLORS.panel;
      ctx.strokeStyle = isActive
        ? COLORS.terracotta
        : isPast
        ? "#262320"
        : "#45403A";
      ctx.lineWidth = 1;

      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 3);
      ctx.fill();
      ctx.stroke();

      // Fret number
      ctx.fillStyle = isActive
        ? "#141312"
        : isPast
        ? COLORS.muted
        : COLORS.ink;
      ctx.font = '600 12px "JetBrains Mono", monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(note.fret), xStart, yCenter + 0.5);
    }

    // 7. Playhead line (Terracotta Amber)
    const phX = Math.round(playheadX) + 0.5;
    ctx.strokeStyle = COLORS.terracotta;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(phX, topPad - 6);
    ctx.lineTo(phX, h - bottomPad + 4);
    ctx.stroke();

    // Playhead cap triangle
    ctx.fillStyle = COLORS.terracotta;
    ctx.beginPath();
    ctx.moveTo(phX - 5, topPad - 10);
    ctx.lineTo(phX + 5, topPad - 10);
    ctx.lineTo(phX, topPad - 3);
    ctx.closePath();
    ctx.fill();

    // 8. Left string nut gutter (drawn last so scrolling notes tuck cleanly behind it)
    ctx.fillStyle = COLORS.panel;
    ctx.fillRect(0, 0, 44, h);
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(44.5, 0);
    ctx.lineTo(44.5, h);
    ctx.stroke();

    for (let i = 0; i < stringCount; i++) {
      const yCenter = topPad + (i + 0.5) * laneHeight;
      ctx.fillStyle = COLORS.ink;
      ctx.font = '600 12px "JetBrains Mono", monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(labels[i], 22, yCenter);
    }
  }
}
