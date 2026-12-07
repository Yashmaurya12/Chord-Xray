"use client";

import React from "react";
import { MixerMap, StemKey } from "@/types/analysis";

interface StemMixerProps {
  isolatedGuitar?: boolean;
  mixer: MixerMap;
  levels: Record<StemKey, number>;
  availableStems?: StemKey[];
  onChange: (next: MixerMap) => void;
}
const STEM_LABELS: { key: StemKey; label: string }[] = [
  { key: "vocals", label: "VOCALS" },
  { key: "guitar", label: "GUITAR" },
  { key: "bass", label: "BASS" },
  { key: "drums", label: "DRUMS" },
  { key: "other", label: "OTHER" },
  { key: "piano", label: "PIANO" },
];

function gainToDb(gain: number): string {
  if (gain <= 0.001) return "-∞ dB";
  const db = 20 * Math.log10(gain);
  const sign = db > 0 ? "+" : "";
  return `${sign}${db.toFixed(1)} dB`;
}
export function StemMixer({ isolatedGuitar, availableStems = ["vocals", "guitar", "bass", "drums"], mixer, levels, onChange }: StemMixerProps) {
  const toggleMute = (key: StemKey) => {
    onChange({
      ...mixer,
      [key]: { ...mixer[key], muted: !mixer[key].muted },
    });
  };

  const toggleSolo = (key: StemKey) => {
    onChange({
      ...mixer,
      [key]: { ...mixer[key], solo: !mixer[key].solo },
    });
  };

  const setGain = (key: StemKey, gain: number) => {
    onChange({
      ...mixer,
      [key]: { ...mixer[key], gain },
    });
  };

  const anySolo = availableStems.some((k) => mixer[k].solo);

  return (
    <div className="bg-[#1C1A18] border border-[#2E2B27] rounded-sm p-4 flex flex-col gap-3">
      <div className="flex items-center justify-between border-b border-[#2E2B27] pb-2">
        <span className="text-[11px] font-semibold tracking-[0.12em] text-[#968E84] uppercase">
          {availableStems.length}-Track Stem Console
        </span>
        <span className="font-mono-tabular text-sm text-[#c7bfb5]">
          {anySolo ? "SOLO ACTIVE" : "STEREO BUS"}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {STEM_LABELS.filter(({ key }) => availableStems.includes(key)).map(({ key, label: defaultLabel }) => {
          const label = key === "guitar" && !isolatedGuitar ? "GUITAR & OTHER" : defaultLabel;
          const st = mixer[key];
          const isSilenced = st.muted || (anySolo && !st.solo);
          const meterPct = isSilenced ? 0 : Math.min(100, Math.round((levels[key] || 0) * 260));

          return (
            <div
              key={key}
              className="bg-[#141312] border border-[#2E2B27] rounded-sm p-3 flex flex-col gap-2.5 group"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold tracking-wider text-[#EAE5DC]">
                  {label}
                </span>
                <span className="font-mono-tabular text-sm text-[#c7bfb5]">
                  {st.muted ? "MUTED" : <span className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">{isSilenced ? "−∞ dBFS" : gainToDb(levels[key]).replace(" dB", " dBFS")}</span>}
                </span>
              </div>

              {/* Analog LED Meter Bar */}
              <div className="h-1.5 w-full bg-[#23201D] border border-[#2E2B27] overflow-hidden"
                role="meter" aria-label={`${label} level`} aria-valuemin={0} aria-valuemax={100}
                aria-valuenow={meterPct} aria-valuetext={`${meterPct}% signal level${isSilenced ? ", silenced" : ""}`}>
                <div
                  className="h-full transition-[width] duration-75"
                  style={{
                    width: `${meterPct}%`,
                    backgroundColor: meterPct > 85 ? "#C26D53" : "#7A9A7E",
                  }}
                />
              </div>

              {/* Gain Fader */}
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.01}
                  value={st.gain}
                  onChange={(e) => setGain(key, parseFloat(e.target.value))}
                  aria-label={`${label} gain`} aria-valuetext={gainToDb(st.gain)}
                  className="studio-slider w-full"
                />
              </div>

              {/* Solo / Mute Tactile Switches */}
              <div className="flex items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => toggleSolo(key)}
                  aria-label={label + " solo"} aria-pressed={st.solo}
                  className={`flex-1 py-1 text-[11px] font-mono-tabular font-semibold border rounded-sm transition-colors cursor-pointer ${
                    st.solo
                      ? "bg-[#D4845A] text-[#141312] border-[#D4845A]"
                      : "bg-[#1C1A18] text-[#968E84] border-[#2E2B27] hover:text-[#EAE5DC]"
                  }`}
                >
                  S
                </button>
                <button
                  type="button"
                  onClick={() => toggleMute(key)}
                  aria-label={label + " mute"} aria-pressed={st.muted}
                  className={`flex-1 py-1 text-[11px] font-mono-tabular font-semibold border rounded-sm transition-colors cursor-pointer ${
                    st.muted
                      ? "bg-[#C26D53] text-[#141312] border-[#C26D53]"
                      : "bg-[#1C1A18] text-[#968E84] border-[#2E2B27] hover:text-[#EAE5DC]"
                  }`}
                >
                  M
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
