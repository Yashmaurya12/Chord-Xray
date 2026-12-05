import type { ChordEvent, TrackAnalysis } from "@/types/analysis";

export interface ReviewedRepeatTarget {
  barIndex: number;
  startSec: number;
  endSec: number;
}

export interface RepeatReviewContext {
  signature: string;
  slot: number;
  targets: ReviewedRepeatTarget[];
}

export interface BarReviewCard {
  barIndex: number;
  startSec: number;
  endSec: number;
  eventIndex: number | null;
  symbol: string;
  confidence: number | null;
  confidenceKind: "calibrated" | "raw";
  alternatives: string[];
}

function boundariesFor(analysis: TrackAnalysis): number[] {
  const supplied = analysis.bar_boundaries;
  if (supplied && supplied.length >= 2 && supplied.every((time, index) =>
    Number.isFinite(time) && (index === 0 || time > supplied[index - 1]))) return supplied;

  const meter = Number(analysis.meta.time_signature.split("/")[0]) || 4;
  const estimated = analysis.beats.filter((_, index) => index % meter === 0);
  return [...new Set([0, ...estimated.filter((time) => time > 0 && time < analysis.meta.duration_sec), analysis.meta.duration_sec])]
    .sort((left, right) => left - right);
}

export function buildBarReviewCards(analysis: TrackAnalysis, chords: ChordEvent[]): BarReviewCard[] {
  const boundaries = boundariesFor(analysis);
  return boundaries.slice(0, -1).flatMap<BarReviewCard>((startSec, barIndex) => {
    const endSec = boundaries[barIndex + 1];
    const overlaps = chords.map((chord, eventIndex) => ({
      chord, eventIndex,
      duration: Math.max(0, Math.min(endSec, chord.end_sec) - Math.max(startSec, chord.start_sec)),
    })).filter((item) => item.duration > 0);
    if (!overlaps.length) return [{ barIndex, startSec, endSec, eventIndex: null,
      symbol: "N.C.", confidence: null, confidenceKind: "raw" as const, alternatives: [] }];

    const primary = [...overlaps].sort((left, right) => right.duration - left.duration)[0];
    const calibrated = overlaps.every((item) => typeof item.chord.calibrated_confidence === "number");
    const confidenceKind = calibrated ? "calibrated" : "raw";
    const weightedTotal = overlaps.reduce((sum, item) => sum + item.duration *
      (calibrated ? item.chord.calibrated_confidence! : item.chord.raw_confidence ?? item.chord.confidence), 0);
    const durationTotal = overlaps.reduce((sum, item) => sum + item.duration, 0);
    const alternatives = [...new Set(overlaps.flatMap((item) => item.chord.alternatives ?? []))]
      .filter((symbol) => symbol !== primary.chord.symbol).slice(0, 3);
    return [{ barIndex, startSec, endSec, eventIndex: primary.eventIndex, symbol: primary.chord.symbol,
      confidence: durationTotal ? weightedTotal / durationTotal : null, confidenceKind, alternatives }];
  });
}

function eventsForTargets(barIndices: number[], cards: BarReviewCard[], chords: ChordEvent[]): ReviewedRepeatTarget[] {
  return barIndices.flatMap((barIndex) => {
    const card = cards[barIndex];
    if (!card || card.eventIndex === null) return [];
    const event = chords[card.eventIndex];
    return event ? [{ barIndex, startSec: event.start_sec, endSec: event.end_sec }] : [];
  });
}

function contextForOccurrences(
  barIndex: number,
  occurrences: number[],
  length: number,
  signature: string,
  cards: BarReviewCard[],
  chords: ChordEvent[],
): RepeatReviewContext | null {
  const containing = occurrences.find((start) => barIndex >= start && barIndex < start + length);
  if (containing === undefined || occurrences.length < 2) return null;
  const slot = barIndex - containing;
  const targetBars = [...new Set(occurrences.map((start) => start + slot))]
    .filter((target) => target >= 0 && target < cards.length);
  const targets = eventsForTargets(targetBars, cards, chords);
  return targets.length >= 2 ? { signature, slot, targets } : null;
}

export function repeatReviewForBar(analysis: TrackAnalysis, barIndex: number, chords: ChordEvent[]): RepeatReviewContext | null {
  const arrangement = analysis.arrangement;
  if (!arrangement) return null;
  const cards = buildBarReviewCards(analysis, chords);

  for (const [sectionIndex, section] of arrangement.sections.entries()) {
    const occurrences = arrangement.section_occurrences?.[sectionIndex] ?? [];
    const length = section.loop_length_bars ?? section.progression.length;
    const context = contextForOccurrences(barIndex, occurrences, length,
      section.progression.join("|"), cards, chords);
    if (context) return context;
  }

  const signature = arrangement.progression.map((item) => item.chord).join("|");
  const length = arrangement.loop_length_bars || arrangement.progression.length;
  return contextForOccurrences(barIndex, arrangement.repeat_starts, length, signature, cards, chords);
}

export function selectedRepeatTargets(context: RepeatReviewContext, includedBars: number[]): ReviewedRepeatTarget[] {
  const included = new Set(includedBars);
  return context.targets.filter((target) => included.has(target.barIndex));
}
