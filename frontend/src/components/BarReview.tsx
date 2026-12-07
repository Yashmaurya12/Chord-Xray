"use client";

import { useEffect, useMemo, useState } from "react";
import type { ChordEvent, TrackAnalysis } from "@/types/analysis";
import { buildBarReviewCards, repeatReviewForBar, selectedRepeatTargets } from "@/lib/barReview";
import type { RepeatReviewContext, ReviewedRepeatTarget } from "@/lib/barReview";
import { foldEffectiveOperations } from "@/lib/editOverlay";
import type { EditOperation, EditResolution, TrackEditDocument } from "@/lib/editOverlay";

interface RepeatPreview {
  eventIndex: number;
  symbol: string;
  context: RepeatReviewContext;
  includedBars: number[];
}

function targetTimeRanges(operation: EditOperation): number[] {
  if (operation.type === "chord.set") return typeof operation.anchor?.startSec === "number" ? [operation.anchor.startSec] : [];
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
    if (byOperation.get(operation.opId) === "unresolved") continue;
    for (const timeSec of targetTimeRanges(operation)) {
      const index = cards.findIndex((card) => timeSec >= card.startSec - 0.001 && timeSec < card.endSec);
      if (index >= 0) result.set(index, operation.groupId);
    }
  }
  return result;
}

export function BarReview({ analysis, displayChords, document, resolutions, chartReference = [], busy = false,
  onSelectAlternative, onApplyRepeats, onRevert }: {
  analysis: TrackAnalysis;
  displayChords: ChordEvent[];
  document: TrackEditDocument | null;
  resolutions: EditResolution[];
  chartReference?: string[];
  busy?: boolean;
  onSelectAlternative: (eventIndex: number, symbol: string) => void;
  onApplyRepeats: (eventIndex: number, symbol: string, context: RepeatReviewContext, targets: ReviewedRepeatTarget[]) => void;
  onRevert: (groupId: string) => void;
}) {
  const cards = useMemo(() => buildBarReviewCards(analysis, displayChords), [analysis, displayChords]);
  const editedGroups = useMemo(() => groupByEditedBar(cards, document, resolutions), [cards, document, resolutions]);
  const [selectedBar, setSelectedBar] = useState<number | null>(null);
  const [preview, setPreview] = useState<RepeatPreview | null>(null);
  const [filters, setFilters] = useState({ uncertain: false, edited: false, differs: false });
  const [nextUncertain, setNextUncertain] = useState(-1);

  const visibleCards = useMemo(() => cards.filter((card) => {
    const confidence = card.confidence ?? 0;
    if (filters.uncertain && confidence >= .72) return false;
    if (filters.edited && !editedGroups.has(card.barIndex)) return false;
    if (filters.differs && (!chartReference.length || chartReference.includes(card.symbol))) return false;
    return true;
  }), [cards, filters, editedGroups, chartReference]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "n" || event.altKey || event.ctrlKey || event.metaKey ||
        event.target instanceof HTMLElement && event.target.closest("input, textarea, select, button, [contenteditable]")) return;
      const candidates = visibleCards.filter((card) => card.confidence === null || card.confidence < .72);
      if (!candidates.length) return;
      event.preventDefault();
      const current = candidates.findIndex((card) => selectedBar === null || card.barIndex > selectedBar);
      const next = candidates[current >= 0 ? current : 0];
      setSelectedBar(next.barIndex);
      setNextUncertain(next.barIndex);
      requestAnimationFrame(() => window.document.getElementById(`review-bar-${next.barIndex}`)?.focus());
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visibleCards, selectedBar]);

  const card = cards.find((item) => item.barIndex === selectedBar) ?? null;
  const eventIndex = card?.eventIndex ?? null;
  const editedGroup = card ? editedGroups.get(card.barIndex) : undefined;
  const repeatContext = card ? repeatReviewForBar(analysis, card.barIndex, analysis.chords) : null;
  const ownPreview = preview && card?.eventIndex === preview.eventIndex ? preview : null;

  return <section className="studio-panel space-y-4" aria-labelledby="bar-review-title">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 id="bar-review-title" className="text-xl font-semibold">Bar-by-bar review</h2>
        <p className="text-sm opacity-85">Confidence measures chord evidence agreement, not the probability that a chord is correct.</p>
      </div>
      <button type="button" className="playalong-button" onClick={() => {
        const candidates = visibleCards.filter((item) => item.confidence === null || item.confidence < .72);
        const next = candidates.find((item) => selectedBar === null || item.barIndex > selectedBar) ?? candidates[0];
        if (next) {
          setSelectedBar(next.barIndex); setNextUncertain(next.barIndex);
          requestAnimationFrame(() => window.document.getElementById(`review-bar-${next.barIndex}`)?.focus());
        }
      }}>Next uncertain bar <kbd>N</kbd></button>
    </header>

    <div className="flex flex-wrap gap-4 text-sm" aria-label="Filter reviewed bars">
      <label><input type="checkbox" checked={filters.uncertain} onChange={(event) => setFilters((prior) => ({ ...prior, uncertain: event.target.checked }))} /> Low confidence only</label>
      <label><input type="checkbox" checked={filters.edited} onChange={(event) => setFilters((prior) => ({ ...prior, edited: event.target.checked }))} /> Edited only</label>
      <label title={chartReference.length ? "Show bars that differ from the loaded chart." : "Load or compare a chart first."}>
        <input type="checkbox" disabled={!chartReference.length} checked={filters.differs}
          onChange={(event) => setFilters((prior) => ({ ...prior, differs: event.target.checked }))} /> Differs from chart
      </label>
    </div>

    <div className="flex flex-wrap items-center gap-3 text-xs" aria-label="Chord confidence legend">
      <span><i className="review-swatch" data-band="low" /> Low &lt;50%</span>
      <span><i className="review-swatch" data-band="medium" /> Medium 50–71%</span>
      <span><i className="review-swatch" data-band="high" /> High ≥72%</span>
      <span>Raw or calibrated agreement</span>
    </div>

    {visibleCards.length ? <ol className="review-heat-strip" aria-label="Confidence by bar">
      {visibleCards.map((item) => {
        const confidence = item.confidence ?? 0;
        const band = item.confidence === null || confidence < .5 ? "low" : confidence < .72 ? "medium" : "high";
        const isSelected = item.barIndex === selectedBar;
        return <li key={item.barIndex}>
          <button id={`review-bar-${item.barIndex}`} type="button" className="review-heat-cell" data-band={band}
            aria-pressed={isSelected} aria-current={item.barIndex === nextUncertain ? "true" : undefined}
            title={`Bar ${item.barIndex + 1}: ${item.symbol}; ${item.confidence === null ? "confidence unavailable" : `${Math.round(confidence * 100)}% ${item.confidenceKind} agreement`}`}
            onClick={() => { setSelectedBar(item.barIndex); setPreview(null); }}>
            <span>Bar {item.barIndex + 1}</span><strong>{item.symbol}</strong>
            {editedGroups.has(item.barIndex) && <small>Edited</small>}
          </button>
        </li>;
      })}
    </ol> : <p className="rounded border border-[#45403a] p-3">No bars match these filters.</p>}

    {card && <section className="rounded-xl border border-[#655b51] bg-[#171513] p-4" aria-live="polite"
      aria-label={`Details for bar ${card.barIndex + 1}`}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold">Bar {card.barIndex + 1} · {card.symbol}</h3>
        {editedGroup && <span className="studio-repeat">Edited</span>}
      </header>
      <p title="Agreement between the selected chord and the audio evidence; this is not an accuracy probability.">
        Confidence band: <strong>{card.confidence === null ? "Unavailable" : card.confidence < .5 ? "Low" : card.confidence < .72 ? "Medium" : "High"}</strong>
        {card.confidence !== null && <> · {Math.round(card.confidence * 100)}% {card.confidenceKind} agreement</>}
      </p>
      <div className="mt-3 space-y-2">
        <p className="text-sm font-semibold">Alternative chords</p>
        {eventIndex !== null && card.alternatives.length
          ? <div className="flex flex-wrap gap-2" role="group" aria-label={`Alternatives for bar ${card.barIndex + 1}`}>
            {card.alternatives.map((symbol) => <button key={symbol} type="button" className="playalong-button" disabled={busy}
              title="Use this chord in this bar" onClick={() => onSelectAlternative(eventIndex, symbol)}>{symbol}</button>)}
          </div>
          : <p className="text-sm">No saved alternatives for this bar.</p>}
      </div>
      {eventIndex !== null && editedGroup && <button type="button" className="mt-3 min-h-11 underline" disabled={busy}
        title="Undo this edit group, including repeated bars changed with it" onClick={() => onRevert(editedGroup)}>Revert edit</button>}
      {eventIndex !== null && repeatContext && repeatContext.targets.length > 0 && !ownPreview && <button type="button" className="playalong-button mt-3" disabled={busy}
        onClick={() => setPreview({ eventIndex, symbol: card.symbol, context: repeatContext,
          includedBars: repeatContext.targets.map((target) => target.barIndex) })}>
        Apply to repeats (preview) · {repeatContext.targets.length} matching bars
      </button>}
      {ownPreview && <section className="mt-3 space-y-2 border-t border-[#51483e] pt-3" aria-label="Repeat edit preview">
        <h4 className="font-semibold">Preview {ownPreview.symbol} in matching bars</h4>
        <p className="text-sm">Uncheck bars to leave them unchanged. The selected time ranges become one undoable edit.</p>
        <ul className="space-y-1">{ownPreview.context.targets.map((target) => {
          const checked = ownPreview.includedBars.includes(target.barIndex);
          const targetChord = analysis.chords.find((chord) => Math.abs(chord.start_sec - target.startSec) < 0.02)?.symbol ?? "chord";
          return <li key={`${target.barIndex}-${target.startSec}`}><label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={checked} disabled={busy} onChange={() => setPreview((previous) => previous
              ? { ...previous, includedBars: checked ? previous.includedBars.filter((bar) => bar !== target.barIndex)
                : [...previous.includedBars, target.barIndex] } : null)} />
            Bar {target.barIndex + 1}: {targetChord} → {ownPreview.symbol}
          </label></li>;
        })}</ul>
        <div className="flex gap-2">
          <button type="button" className="playalong-button" disabled={busy || !ownPreview.includedBars.length}
            onClick={() => { onApplyRepeats(ownPreview.eventIndex, ownPreview.symbol, ownPreview.context,
              selectedRepeatTargets(ownPreview.context, ownPreview.includedBars)); setPreview(null); }}>
            Apply to {ownPreview.includedBars.length} bars
          </button>
          <button type="button" className="playalong-button" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
        </div>
      </section>}
    </section>}
  </section>;
}
