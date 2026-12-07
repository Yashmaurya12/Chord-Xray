'use client';
import { useEffect, useState } from "react";
import { transposeChord } from "@/lib/chordDatabase";
import { simplifyChord } from "@/components/ChordProgression";
import type { ChordEvent } from "@/types/analysis";

function normalize(symbol: string, capo: number) {
  const parts = symbol.split("/");
  const root = transposeChord(parts[0], capo);
  const bass = parts[1] ? transposeChord(parts[1], capo) : null;
  return root && parts.length <= 2 && (!parts[1] || bass) ? root + (bass ? "/" + bass : "") : null;
}
export function ChartCheck({ chords, title, onSeek, onReferenceChange, onUseChartChord }: {
  chords: ChordEvent[]; title: string; onSeek: (time: number) => void;
  onReferenceChange?: (symbols: string[]) => void;
  onUseChartChord?: (eventIndex: number, chartChord: string) => void;
}) {
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [capo, setCapo] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [reference, setReference] = useState<string[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setMessage("Checking Ultimate Guitar…");
    fetch("/api/ultimate-guitar", {method: "POST", headers: {"Content-Type":"application/json"},
      body: JSON.stringify({title}), signal: controller.signal})
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        setUrl(data.url); setText(data.content); setCapo(data.capo);
        compare(data.content, data.capo);
      })
      .catch(error => { if (!controller.signal.aborted) setMessage("Chart check unavailable. " + error.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [title]);
  async function load() {
    setBusy(true); setReference([]); onReferenceChange?.([]);
    try {
      const response = await fetch("/api/ultimate-guitar", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({url})});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setText(data.content); setCapo(data.capo); setMessage("Confirm the recording, tuning and capo before comparing.");
    } catch (error) { setMessage(String(error)); }
    finally { setBusy(false); }
  }
  function compare(chartText = text, chartCapo = capo) {
    const tagged = [...chartText.matchAll(/\[ch\]([^[]+)\[\/ch\]/g)].map(match => match[1]);
    const tokens = tagged.length ? tagged : chartText.split(/\n/).flatMap(line => {
      const words = line.trim().split(/\s+/).filter(word => !/^[|:]+$/.test(word));
      return words.length && words.every(word => normalize(word, 0)) ? words : [];
    });
    const parsed = tokens.map(token => normalize(token.trim(), chartCapo)).filter((chord): chord is string => Boolean(chord));
    const unique = [...new Set(parsed)];
    setReference(unique);
    onReferenceChange?.(unique);
    setMessage(parsed.length ? "Chart agreement does not establish 95% accuracy or verify timing." : "Paste chord-only lines, for example Am F C G.");
  }
  const detected = [...new Set(chords.filter(chord => chord.symbol !== "N.C.").map(chord => chord.symbol))];
  const usedDetected = new Set<string>();
  const rows = reference.map((chartChord) => {
    if (detected.includes(chartChord)) { usedDetected.add(chartChord); return { chartChord, detected: chartChord, status: "match" as const }; }
    const extension = detected.find((symbol) => simplifyChord(symbol) === simplifyChord(chartChord));
    if (extension) { usedDetected.add(extension); return { chartChord, detected: extension, status: "extension" as const }; }
    return { chartChord, detected: "—", status: "missing" as const };
  });
  const extra = detected.filter((symbol) => !usedDetected.has(symbol));
  return <section className="rounded-xl border p-4 space-y-3">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <h2 className="text-lg font-semibold">Chart check</h2>
      <details className="studio-help"><summary aria-label="Chart check information">i</summary>
        <div className="studio-popover"><p>Chord agreement is a guide, not a proof of accuracy. Check that the chart matches this recording and tuning.</p></div>
      </details>
    </header>
    <p role="status">{message}</p>
    <details><summary className="min-h-11 cursor-pointer py-2">Choose a chart manually</summary>
    <a className="underline" target="_blank" rel="noreferrer" href={"https://www.ultimate-guitar.com/search.php?search_type=title&value=" + encodeURIComponent(title)}>Find a chart for {title}</a>
    <p>Choose the same recording and tuning. Load its URL or paste chord text.</p>
    <input aria-label="Chart URL" className="w-full bg-transparent border p-2" value={url} onChange={event => {setUrl(event.target.value); setReference([]); onReferenceChange?.([]);}} placeholder="https://tabs.ultimate-guitar.com/tab/..." />
    <button disabled={busy || !url} onClick={load}>{busy ? "Loading..." : "Load chart"}</button>
    <textarea aria-label="Reference chords" className="w-full bg-transparent border p-2" rows={4} value={text} onChange={event => {setText(event.target.value); setReference([]); onReferenceChange?.([]);}} />
    <label>Chart capo <input type="number" min={0} max={12} value={capo} className="w-16 bg-transparent border" onChange={event => {setCapo(Number(event.target.value)); setReference([]); onReferenceChange?.([]);}} /></label>
    <button className="border p-2 ml-3" disabled={busy || !text || !Number.isInteger(capo) || capo < 0 || capo > 12} onClick={() => compare()}>Compare chords</button>
    </details>
    {reference.length > 0 && <div className="overflow-x-auto">
      <table className="chart-check-table w-full text-left">
        <thead><tr><th scope="col">Chart</th><th scope="col">Detected</th><th scope="col">Status</th></tr></thead>
        <tbody>
          {rows.map((row) => <tr key={row.chartChord}>
            <td>{row.chartChord}</td><td>{row.detected}</td>
            <td><span className="chart-status" data-status={row.status}>
              {row.status === "match" ? "✓ Match" : row.status === "extension" ? "~ Extension only · likely match" : "! Missing"}
            </span>
              {row.status === "extension" && onUseChartChord && <button type="button" className="ml-2 underline"
                onClick={() => {
                  const index = chords.findIndex((chord) => chord.symbol === row.detected);
                  if (index >= 0) onUseChartChord(index, row.chartChord);
                }}>Use chart’s simpler chord</button>}
            </td>
          </tr>)}
          {extra.map((symbol) => <tr key={`extra-${symbol}`}>
            <td>—</td><td>{symbol}</td><td><span className="chart-status" data-status="extra">+ Extra</span></td>
          </tr>)}
        </tbody>
      </table>
    </div>}
  </section>;
}
