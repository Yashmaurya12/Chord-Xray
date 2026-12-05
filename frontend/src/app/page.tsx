"use client";

import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Upload, Link as LinkIcon, Play, Disc3, ArrowRight } from "lucide-react";
import { SongSearch } from "@/components/SongSearch";
import { IngestResponse, JobStatusResponse, TrackMeta } from "@/types/analysis";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

interface CachedTrackItem {
  track_id: string;
  meta: TrackMeta;
}

export default function HomePage() {
  const router = useRouter();
  const [pendingJob, setPendingJob] = useState<IngestResponse | null>(null);
  const ingestingYouTube = useRef(false);
  const [ytUrl, setYtUrl] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [progress, setProgress] = useState<number>(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [cachedTracks, setCachedTracks] = useState<CachedTrackItem[]>([]);
  const previewJobOpened = useRef<string | null>(null);

  useEffect(() => {
    fetch(`${API_URL}/api/tracks`)
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (Array.isArray(data)) setCachedTracks(data);
      })
      .catch(() => {
        // Backend may not be running in standalone frontend mode
      });
  }, []);

  useEffect(() => {
    try {
      const saved = sessionStorage.getItem("chord-xray:pending-upload");
      if (saved) setPendingJob(JSON.parse(saved));
    } catch {
      // Analysis can still run when browser storage is unavailable.
    }
  }, []);

  useEffect(() => {
    if (!pendingJob) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let source: EventSource | null = null;
    setStatusMsg("Queued for stem separation…");

    function finish() {
      try { sessionStorage.removeItem("chord-xray:pending-upload"); } catch { /* Storage is optional. */ }
      setPendingJob(null);
      setStatusMsg(null);
    }

    function consume(job: JobStatusResponse, trackId: string) {
      if (controller.signal.aborted) return;
      setProgress(job.progress);
      const eta = job.eta_seconds && job.eta_seconds > 0 ? ` · about ${Math.ceil(job.eta_seconds / 60)} min left` : "";
      setStatusMsg(job.stage.replaceAll("_", " ") + eta);
      if (job.preview_url && job.status === "processing" && previewJobOpened.current !== job.job_id) {
        previewJobOpened.current = job.job_id;
        router.push(`/studio/${trackId}?job=${job.job_id}`);
        return;
      }
      if (job.status === "completed") {
        finish();
        router.push(`/studio/${trackId}`);
      } else if (job.status === "failed" || job.status === "cancelled") {
        setErrorMsg(job.status === "cancelled" ? "Analysis cancelled." : job.error || "Analysis pipeline failed");
        finish();
      }
    }

    async function poll(jobId: string, trackId: string) {
      try {
        const res = await fetch(`${API_URL}/api/jobs/${jobId}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (res.status === 404) {
          setErrorMsg("Analysis job expired. Submit the audio again.");
          finish();
          return;
        }
        if (!res.ok) throw new Error("Analysis server is temporarily unavailable.");
        const job: JobStatusResponse = await res.json();
        if (controller.signal.aborted) return;
        consume(job, trackId);
        if (["completed", "failed", "cancelled"].includes(job.status)) return;
      } catch {
        if (controller.signal.aborted) return;
        setStatusMsg("Waiting for the analysis server to reconnect…");
      }
      if (!controller.signal.aborted) timer = window.setTimeout(() => poll(jobId, trackId), 1500);
    }

    source = new EventSource(`${API_URL}/api/jobs/${pendingJob.job_id}/events`);
    source.onmessage = (event) => {
      try {
        const job = JSON.parse(event.data) as JobStatusResponse;
        consume(job, pendingJob.track_id);
        if (["completed", "failed", "cancelled"].includes(job.status)) source?.close();
      } catch { source?.close(); void poll(pendingJob.job_id, pendingJob.track_id); }
    };
    source.onerror = () => {
      source?.close();
      if (!controller.signal.aborted) void poll(pendingJob.job_id, pendingJob.track_id);
    };
    return () => { controller.abort(); window.clearTimeout(timer); source?.close(); };
  }, [pendingJob, router]);

  async function cancelPendingJob() {
    if (!pendingJob) return;
    try {
      const response = await fetch(`${API_URL}/api/jobs/${pendingJob.job_id}/cancel`, { method: "POST" });
      if (!response.ok) throw new Error("Could not cancel this analysis.");
      const status = await response.json() as JobStatusResponse;
      if (status.status === "cancelled") {
        try { sessionStorage.removeItem("chord-xray:pending-upload"); } catch { /* Optional. */ }
        setPendingJob(null);
        setStatusMsg(null);
        setProgress(0);
        setErrorMsg("Analysis cancelled.");
      } else {
        setStatusMsg("Cancellation requested. The current audio step will finish first…");
      }
    } catch (err) { setErrorMsg(err instanceof Error ? err.message : "Could not cancel this analysis."); }
  }

  function watchJob(job: IngestResponse) {
    try { sessionStorage.setItem("chord-xray:pending-upload", JSON.stringify(job)); } catch { /* Storage is optional. */ }
    setPendingJob(job);
  }

  const handleFileUpload = async (file: File) => {
    if (statusMsg) return;
    setErrorMsg(null);
    setProgress(5);
    setStatusMsg(`Uploading ${file.name}...`);

    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`${API_URL}/api/ingest/upload`, {
        method: "POST",
        body: form,
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || "Upload failed");
      }
      const data: IngestResponse = await res.json();
      if (data.cached || data.status === "completed") {
        router.push(`/studio/${data.track_id}`);
      } else {
        watchJob(data);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Could not reach backend API. Try the bundled demo below."
      );
      setStatusMsg(null);
    }
  };

  const analyzeYouTube = async (url: string) => {
    if (!url.trim() || statusMsg || ingestingYouTube.current) return;
    ingestingYouTube.current = true;
    setErrorMsg(null);
    setProgress(5);
    setStatusMsg("Fetching audio from YouTube...");

    try {
      const res = await fetch(`${API_URL}/api/ingest/youtube`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: url.trim() }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.detail || "YouTube ingest failed");
      }
      const data: IngestResponse = await res.json();
      if (data.cached || data.status === "completed") {
        router.push(`/studio/${data.track_id}`);
      } else {
        watchJob(data);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "YouTube ingest failed";
      setErrorMsg(
        msg.toLowerCase().includes("fetch")
          ? `Backend API unreachable at ${API_URL}. Start the Python backend (or Docker Compose) to analyze YouTube URLs, or open the bundled demo.`
          : msg
      );
      setStatusMsg(null);
    } finally {
      ingestingYouTube.current = false;
    }
  };

  return (
    <main className="min-h-screen bg-[#141312] text-[#EAE5DC] flex flex-col">
      {/* Top Studio Header */}
      <header className="border-b border-[#2E2B27] bg-[#1C1A18] px-4 py-3.5 flex flex-wrap items-center justify-between gap-2 sm:px-6">
        <div className="flex items-center gap-3">
          <Disc3 className="w-5 h-5 text-[#D4845A]" />
          <span className="font-semibold tracking-tight text-base">CHORD X-RAY</span>
          <span className="hidden sm:inline font-mono-tabular text-[11px] px-2 py-0.5 border border-[#2E2B27] text-[#968E84] rounded-sm">
            4-STEM FRETBOARD STUDIO
          </span>
        </div>
        <button
          type="button"
          onClick={() => router.push("/studio/demo")}
          className="flex items-center gap-2 px-3 py-1.5 bg-[#D4845A] text-[#141312] text-xs font-semibold rounded-sm hover:bg-[#df926a] transition-colors cursor-pointer"
        >
          <Play className="w-3.5 h-3.5" />
          OPEN BUNDLED DEMO
        </button>
        <a href="/setup" className="px-3 py-1.5 text-xs text-[#c7bfb5] underline-offset-4 hover:underline">Setup status</a>
      </header>

      {/* Main Console Grid */}
      <div className="max-w-4xl w-full mx-auto px-6 py-10 flex flex-col gap-6">
        <details open className="rounded-lg border border-[#2E2B27] bg-[#1C1A18]">
          <summary className="cursor-pointer px-4 py-3 text-sm font-semibold">
            <Upload aria-hidden="true" className="mr-2 inline h-4 w-4 text-[#D4845A]" />
            Upload a song to get started
          </summary>
          <div className="flex flex-col gap-3 border-t border-[#2E2B27] p-3">
        {/* Audio File Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const file = e.dataTransfer.files?.[0];
            if (file) handleFileUpload(file);
          }}
          className={`bg-[#1C1A18] border rounded-sm p-3 flex flex-col items-center justify-center text-center gap-3 transition-colors ${
            isDragging ? "border-[#D4845A]" : "border-[#2E2B27]"
          }`}
        >
          <div>
            <p className="text-sm font-medium text-[#EAE5DC]">
              Drop an MP3, WAV, FLAC, or M4A file here
            </p>
          </div>
          <label className="mt-2 px-4 py-1.5 bg-[#141312] border border-[#2E2B27] text-xs font-semibold text-[#EAE5DC] rounded-sm hover:border-[#D4845A] cursor-pointer">
            SELECT AUDIO FILE
            <input
              type="file"
              disabled={Boolean(statusMsg)}
              accept="audio/*"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleFileUpload(file);
              }}
            />
          </label>
        </div>

        {/* YouTube Ingest Bar */}
        <form
          onSubmit={(event) => { event.preventDefault(); void analyzeYouTube(ytUrl); }}
          className="bg-[#1C1A18] border border-[#2E2B27] rounded-sm p-4 flex flex-col sm:flex-row gap-3"
        >
          <div className="flex items-center gap-2 flex-1 bg-[#141312] border border-[#2E2B27] rounded-sm px-3 py-2">
            <LinkIcon className="w-4 h-4 text-[#968E84]" />
            <input
              type="url"
              aria-label="YouTube URL"
              value={ytUrl}
              onChange={(e) => setYtUrl(e.target.value)}
              placeholder="Paste YouTube URL (e.g. https://www.youtube.com/watch?v=...)"
              className="bg-transparent text-xs text-[#EAE5DC] placeholder-[#968E84] outline-none w-full"
            />
          </div>
          <button
            type="submit"
            disabled={!ytUrl.trim() || Boolean(statusMsg)}
            className="px-4 py-2 bg-[#141312] border border-[#2E2B27] text-xs font-semibold text-[#EAE5DC] rounded-sm hover:border-[#D4845A] disabled:opacity-40 cursor-pointer"
          >
            ANALYZE URL
          </button>
        </form>
          </div>
        </details>

        <SongSearch
          sessions={[
            ...cachedTracks.map((track) => ({ id: track.track_id, title: track.meta.title })),
            { id: "demo", title: "Warm Analog Groove", description: "Bundled demo" },
          ]}
          onOpen={(id) => router.push(`/studio/${id}`)}
          apiUrl={API_URL}
          busy={Boolean(statusMsg)}
          onAnalyze={(videoId) => analyzeYouTube("https://www.youtube.com/watch?v=" + videoId)}
        />

        {/* Job Progress / Error */}
        {statusMsg && (
          <div className="bg-[#1C1A18] border border-[#7A9A7E] rounded-sm p-4 flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs">
              <span className="uppercase tracking-wider text-[#7A9A7E] font-semibold">
                {statusMsg}
              </span>
              <span className="font-mono-tabular text-[#EAE5DC]">
                {Math.round(progress)}%
              </span>
            </div>
            <div className="h-1.5 w-full bg-[#141312] border border-[#2E2B27]">
              <div
                className="h-full bg-[#7A9A7E] transition-all duration-300"
                style={{ width: `${progress}%` }}
              />
            </div>
            {pendingJob && <button type="button" onClick={() => void cancelPendingJob()}
              className="self-end text-xs text-[#c7bfb5] underline underline-offset-4 hover:text-white">Cancel analysis</button>}
          </div>
        )}

        {errorMsg && (
          <div className="bg-[#1C1A18] border border-[#C26D53] rounded-sm p-3 text-xs text-[#C26D53]">
            {errorMsg}
          </div>
        )}

        {/* Quick Demo + Cached Sessions */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="bg-[#1C1A18] border border-[#2E2B27] rounded-sm p-4 flex flex-col justify-between gap-3">
            <div>
              <span className="text-[11px] font-semibold tracking-[0.12em] text-[#7A9A7E] uppercase">
                Instant Studio Preview
              </span>
              <h2 className="text-sm font-semibold text-[#EAE5DC] mt-1">
                Warm Analog Groove (G – Em – C – D)
              </h2>
              <p className="text-xs text-[#968E84] mt-1">
                4 phase-locked stems synthesized locally at 110 BPM. Test 0.5x slowdown,
                A-B looping, and the 60fps fretboard immediately.
              </p>
            </div>
            <button
              type="button"
              onClick={() => router.push("/studio/demo")}
              className="flex items-center justify-between px-3 py-2 bg-[#141312] border border-[#2E2B27] text-xs font-semibold text-[#EAE5DC] rounded-sm hover:border-[#D4845A] cursor-pointer"
            >
              <span>LAUNCH DEMO SESSION</span>
              <ArrowRight className="w-3.5 h-3.5 text-[#D4845A]" />
            </button>
          </div>

          <div className="bg-[#1C1A18] border border-[#2E2B27] rounded-sm p-4 flex flex-col gap-2">
            <span className="text-[11px] font-semibold tracking-[0.12em] text-[#968E84] uppercase">
              Cached Sessions ({cachedTracks.length})
            </span>
            {cachedTracks.length === 0 ? (
              <p className="text-xs text-[#968E84] py-4">
                No analyzed tracks cached yet. Upload an audio file or start the backend.
              </p>
            ) : (
              <div className="flex flex-col gap-1.5 max-h-36 overflow-y-auto">
                {cachedTracks.map((t) => (
                  <button
                    key={t.track_id}
                    type="button"
                    onClick={() => router.push(`/studio/${t.track_id}`)}
                    className="flex items-center justify-between px-3 py-2 bg-[#141312] border border-[#2E2B27] rounded-sm text-left hover:border-[#D4845A] cursor-pointer"
                  >
                    <span className="text-xs font-medium text-[#EAE5DC] truncate">
                      {t.meta.title}
                    </span>
                    <span className="font-mono-tabular text-[11px] text-[#968E84]">
                      {t.meta.bpm} BPM
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
