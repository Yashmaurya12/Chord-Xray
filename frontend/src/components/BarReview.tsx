"use client";

import { useMemo, useState } from "react";
import type { ChordEvent, TrackAnalysis } from "@/types/analysis";
import { buildBarReviewCards, repeatReviewForBar, selectedRepeatTargets } from "@/lib/barReview";
import type { RepeatReviewContext, ReviewedRepeatTarget } from "@/lib/barReview";
import { foldEffectiveOperations } from "@/lib/editOverlay";
import type { EditOperation, EditResolution, TrackEditDocument } from "@/lib/editOverlay";

interface RepeatPreview {
  barIndex: number;
  eventIndex: number;
  symbol: string;
  context: RepeatReviewContext;
  includedBars: number[];
}

function targetTimeRanges(operation: EditOperation): number[] {
  if (operation.type === "chord.set") {
    return typeof operation.anchor?.startSec === "number" ? [operation.anchor.startSec] : [];
  }
  if (operation.type === "chord.repeatSet" && Array.isArray(operation.payload.targets)) {
    return operation.payload.targets.flatMap((target) => target && typeof target === "object"
      && "startSec" in target && typeof target.startSec === "number" ? [target.startSec] : []);
  }
  return [];
}

function groupByEditedBar(cards: ReturnType<typeof buildBarReviewCards>, document: TrackEditDocument | null,
  resolutions: EditResolution[]) {
  const byOperation = new Map(resolutions.map((item) => [item.opId, item.status]));
  const result = new Map<number, string>();
  const operations = foldEffectiveOperations(document?.operations ?? []);
  for (const operation of operations) {
    if (operation.type !== "chord.set" && operation.type !== "chord.repeatSet") continue;
    const status = byOperation.get(operation.opId);
    if (status === "unresolved") continue;
    for (const timeSec of targetTimeRanges(operation)) {
      const index = cards.findIndex((card) => timeSec >= card.startSec - 0.001 && timeSec < card.endSec);
      if (index >= 0) result.set(index, operation.groupId);
    }
  }
  return result;
}

export function BarReview({ analysis, displayChords, document, resolutions, busy = false, onSelectAlternative, onApplyRepeats, onRevert }: {
  analysis: TrackAnalysis;
  displayChords: ChordEvent[];
  document: TrackEditDocument | null;
  resolutions: EditResolution[];
  busy?: boolean;
  onSelectAlternative: (eventIndex: number, symbol: string) => void;
  onApplyRepeats: (eventIndex: number, symbol: string, context: RepeatReviewContext,
    targets: ReviewedRepeatTarget[]) => void;
  onRevert: (groupId: string) => void;
}) {
  const cards = useMemo(() => buildBarReviewCards(analysis, displayChords), [analysis, displayChords]);
  const editedGroups = useMemo(() => groupByEditedBar(cards, document, resolutions), [cards, document, resolutions]);
  const [preview, setPreview] = useState<RepeatPreview | null>(null);

  return <section className="studio-panel space-y-3" aria-labelledby="bar-review-title">
    <header>
      <h2 id="bar-review-title" className="text-xl font-semibold">Bar-by-bar review</h2>
      <p className="text-sm opacity-75">Confidence is duration-weighted per bar. Each value is labeled raw or calibrated; alternatives come from the analysis candidates.</p>
    </header>
    <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" aria-label="Chord confidence by bar">
      {cards.map((card) => {
        const eventIndex = card.eventIndex;
        const editedGroup = editedGroups.get(card.barIndex);
        const currentChord = eventIndex === null ? card.symbol : displayChords[eventIndex]?.symbol ?? card.symbol;
        const repeatContext = repeatReviewForBar(analysis, card.barIndex, analysis.chords);
        const ownPreview = preview?.barIndex === card.barIndex ? preview : null;
        return <li key={card.barIndex} className="min-w-0 rounded-xl border border-[#51483e] bg-[#171513] p-3">
          <header className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Bar {card.barIndex + 1}</h3>
            {editedGroup && <span className="studio-repeat" aria-label={`Bar ${card.barIndex + 1} edited`}>Edited</span>}
          </header>
          <p className="my-2 text-2xl font-semibold">{currentChord}</p>
          {card.confidence !== null
            ? <p className="text-xs text-[#c7bfb5]">{Math.round(card.confidence * 100)}% {card.confidenceKind} confidence</p>
            : <p className="text-xs text-[#c7bfb5]">Confidence unavailable</p>}
          <p className="mt-2 text-xs text-[#c7bfb5]">{card.alternatives.length ? "Alternative chords" : "No saved alternatives for this bar"}</p>
          {eventIndex !== null && card.alternatives.length > 0 && <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label={`Alternatives for bar ${card.barIndex + 1}`}>
            {card.alternatives.map((symbol) => <div key={symbol} className="inline-flex overflow-hidden rounded border border-[#655b51]">
              <button type="button" className="min-h-10 px-2" disabled={busy} aria-label={`Use ${symbol} for bar ${card.barIndex + 1}`}
                title="Use this chord in this bar" onClick={() => onSelectAlternative(eventIndex, symbol)}>{symbol}</button>
              {repeatContext && <button type="button" className="min-h-10 border-l border-[#655b51] px-2 text-xs" disabled={busy}
                aria-label={`Preview applying ${symbol} to repeats of bar ${card.barIndex + 1}`}
                onClick={() => setPreview({ barIndex: card.barIndex, eventIndex, symbol, context: repeatContext,
                  includedBars: repeatContext.targets.map((target) => target.barIndex) })}>Repeats…</button>}
            </div>)}
          </div>}
          {eventIndex !== null && editedGroup && <button type="button" className="mt-2 min-h-10 underline" disabled={busy}
            title="Undo this edit group, including any repeated bars it changed"
            onClick={() => onRevert(editedGroup)}>Revert edit</button>}
          {ownPreview && <section className="mt-3 space-y-2 border-t border-[#51483e] pt-3"
            aria-label={`Review repeated chord changes for bar ${card.barIndex + 1}`}>
            <h4 className="font-semibold">Preview {ownPreview.symbol} in repeated bars</h4>
            <p className="text-xs text-[#c7bfb5]">Uncheck any bar to exclude it. The checked time ranges will be saved together as one edit.</p>
            <ul className="space-y-1">
              {ownPreview.context.targets.map((target) => {
                const checked = ownPreview.includedBars.includes(target.barIndex);
                const targetChord = analysis.chords.find((chord) => Math.abs(chord.start_sec - target.startSec) < 0.02)?.symbol ?? "chord";
                return <li key={`${target.barIndex}-${target.startSec}`}>
                  <label className="flex min-h-10 items-center gap-2 text-sm">
                    <input type="checkbox" checked={checked} disabled={busy} onChange={() => setPreview((previous) => previous
                      ? { ...previous, includedBars: checked
                        ? previous.includedBars.filter((bar) => bar !== target.barIndex)
                        : [...previous.includedBars, target.barIndex] } : null)} />
                    Bar {target.barIndex + 1}: {targetChord} → {ownPreview.symbol}
                  </label>
                </li>;
              })}
            </ul>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="playalong-button" disabled={busy || !ownPreview.includedBars.length}
                onClick={() => {
                  const targets = selectedRepeatTargets(ownPreview.context, ownPreview.includedBars);
                  onApplyRepeats(ownPreview.eventIndex, ownPreview.symbol, ownPreview.context, targets);
                  setPreview(null);
                }}>Apply to {ownPreview.includedBars.length} bars</button>
              <button type="button" className="playalong-button" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
            </div>
          </section>}
        </li>;
      })}
    </ol>
  </section>;
}
