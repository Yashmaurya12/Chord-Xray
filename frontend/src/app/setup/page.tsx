"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, CircleAlert, RefreshCw } from "lucide-react";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

type Check = { available: boolean; status: string; fix?: string | null };
type SetupStatus = {
  status: string;
  ffmpeg: Check;
  yt_dlp: Check;
  demucs: Check;
  demucs_weights: Check;
  basic_pitch: Check;
  device: { selected: string; requested: string };
  disk: { free_gb: number; total_bytes: number };
  demo: { available: boolean; path: string; kind: string };
  prefetch: { status: string; stage: string; error?: string | null };
  phase2?: { beat_tracker: string; beat_this_available: boolean; neural_chords_ready: boolean;
    neural_chords_backend: string; neural_chords_download_on_first_use: boolean; onnxruntime_available: boolean;
    verification_enabled: boolean; calibration_ready: boolean; separator_backend: string;
    separator_model: string; guitar_tuning: string; bass_strings: string | number };
};

const labels: Record<string, string> = {
  ffmpeg: "Audio conversion (FFmpeg)",
  yt_dlp: "YouTube search and import",
  demucs: "Stem separation package",
  demucs_weights: "Separation model files",
  basic_pitch: "Guitar and bass transcription",
};

export default function SetupPage() {
  const [details, setDetails] = useState<SetupStatus | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [prefetchBusy, setPrefetchBusy] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`${API_URL}/health/details`, { cache: "no-store" });
      if (!response.ok) throw new Error("The setup check could not reach the backend.");
      setDetails(await response.json());
    } catch (err) {
      setError(err instanceof Error ? err.message : "The backend is unavailable.");
      setDetails(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    if (details?.prefetch.status !== "running") return;
    const timer = window.setInterval(async () => {
      try {
        const response = await fetch(`${API_URL}/health/details`, { cache: "no-store" });
        if (response.ok) setDetails(await response.json());
      } catch { /* The setup page can retry on the next poll. */ }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [details?.prefetch.status]);

  return <main className="min-h-screen bg-[#141312] px-4 py-8 text-[#EAE5DC] sm:px-8">
    <div className="mx-auto max-w-3xl space-y-6">
      <Link href="/" className="inline-flex items-center gap-2 text-sm text-[#c7bfb5] hover:text-white">
        <ArrowLeft className="h-4 w-4" /> Back to Chord X-Ray
      </Link>
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div><p className="text-xs uppercase tracking-[.2em] text-[#D4845A]">First-run check</p>
          <h1 className="mt-1 text-3xl font-semibold">Setup status</h1>
          <p className="mt-2 text-sm text-[#c7bfb5]">Check audio tools, model files, and available storage.</p></div>
        <button type="button" onClick={() => void refresh()} disabled={loading}
          className="inline-flex min-h-10 items-center gap-2 rounded border border-[#51483e] px-3 text-sm disabled:opacity-50">
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Check again
        </button>
      </header>
      {loading && <p role="status" className="text-sm text-[#c7bfb5]">Checking this installation…</p>}
      {error && <section role="alert" className="rounded border border-[#875c4e] bg-[#261a16] p-4">
        <p className="font-medium">Backend not connected</p><p className="mt-1 text-sm">{error} Start the backend service, then check again.</p>
      </section>}
      {details && <>
        <section className="grid gap-3 sm:grid-cols-2">
          {Object.entries(labels).map(([key, label]) => {
            const item = details[key as keyof SetupStatus] as Check;
            return <article key={key} className="rounded border border-[#39342f] bg-[#1C1A18] p-4">
              <div className="flex items-center gap-2 font-medium">
                {item.available ? <CheckCircle2 className="h-5 w-5 text-[#8bb28e]" />
                  : <CircleAlert className="h-5 w-5 text-[#e5a070]" />}
                {label}
              </div>
              <p className="mt-2 text-sm text-[#c7bfb5]">{item.available ? "Ready" : "Needs attention"}</p>
              {!item.available && item.fix && <p className="mt-2 text-sm text-[#e5c4aa]">{item.fix}</p>}
              {key === "demucs_weights" && <button type="button" disabled={prefetchBusy || details.prefetch.status === "running"}
                onClick={async () => {
                  setPrefetchBusy(true);
                  try { await fetch(`${API_URL}/api/setup/prefetch`, { method: "POST" }); await refresh(); }
                  finally { setPrefetchBusy(false); }
                }} className="mt-3 min-h-9 rounded border border-[#655b51] px-3 text-sm disabled:opacity-50">
                {prefetchBusy || details.prefetch.status === "running" ? "Preparing model…" : "Prefetch model"}
              </button>}
            </article>;
          })}
        </section>
        {details.phase2 && <section className="rounded border border-[#39342f] bg-[#1C1A18] p-4">
          <h2 className="font-medium">Accuracy options</h2>
          <ul className="mt-2 space-y-1 text-sm text-[#c7bfb5]">
            <li>Beat tracker: {details.phase2.beat_tracker}{details.phase2.beat_tracker === "beat_this" && !details.phase2.beat_this_available ? " unavailable; librosa fallback" : ""}</li>
            <li>Chord verification: {details.phase2.verification_enabled ? "on" : "off"}</li>
            <li>Chord model: {details.phase2.neural_chords_ready ? `${details.phase2.neural_chords_backend} ready`
              : details.phase2.neural_chords_download_on_first_use && details.phase2.onnxruntime_available
                ? "CREMA ONNX downloads on first analysis" : "ONNX unavailable; chroma/Viterbi fallback"}</li>
            <li>Confidence calibration: {details.phase2.calibration_ready ? "loaded" : "not loaded; raw confidence only"}</li>
            <li>Separator: {details.phase2.separator_backend} / {details.phase2.separator_model}</li>
            <li>Tuning: {details.phase2.guitar_tuning}; bass strings: {details.phase2.bass_strings}</li>
          </ul>
        </section>}
        {details.prefetch.status !== "idle" && <section role="status" className="rounded border border-[#51483e] bg-[#1C1A18] p-4">
          <h2 className="font-medium">Model setup</h2>
          <p className="mt-1 text-sm text-[#c7bfb5]">{details.prefetch.stage || details.prefetch.status}</p>
          {details.prefetch.status === "failed" && details.prefetch.error && <p className="mt-2 text-sm text-[#e5a070]">{details.prefetch.error}</p>}
          {details.prefetch.status === "running" && <div className="mt-3 h-1.5 overflow-hidden rounded bg-[#141312]">
            <div className="h-full w-1/3 animate-pulse bg-[#D4845A]" />
          </div>}
        </section>}
        <section className="grid gap-3 sm:grid-cols-2">
          <article className="rounded border border-[#39342f] bg-[#1C1A18] p-4">
            <h2 className="font-medium">Processing device</h2>
            <p className="mt-2 text-sm text-[#c7bfb5]">Using <strong className="text-white">{details.device.selected.toUpperCase()}</strong>
              {details.device.requested === "auto" ? " (automatically selected)" : ` (requested: ${details.device.requested})`}.</p>
          </article>
          <article className="rounded border border-[#39342f] bg-[#1C1A18] p-4">
            <h2 className="font-medium">Available storage</h2>
            <p className="mt-2 text-sm text-[#c7bfb5]">{details.disk.free_gb} GB free for audio and model files.</p>
          </article>
        </section>
        <section className="rounded border border-[#39342f] bg-[#1C1A18] p-4">
          <h2 className="font-medium">Try the studio</h2>
          <p className="mt-2 text-sm text-[#c7bfb5]">The bundled demo is ready without backend models or an uploaded recording.</p>
          <Link href={details.demo.path} className="mt-3 inline-flex min-h-10 items-center rounded bg-[#D4845A] px-4 text-sm font-semibold text-[#141312]">Open demo studio</Link>
          <Link href="/settings/storage" className="ml-2 mt-3 inline-flex min-h-10 items-center rounded border border-[#655b51] px-4 text-sm">Manage storage</Link>
        </section>
      </>}
    </div>
  </main>;
}
