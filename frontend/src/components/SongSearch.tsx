"use client";

import { useEffect, useState } from "react";
import { ArrowRight, Search } from "lucide-react";

interface Session {
  id: string;
  title: string;
  description?: string;
}

interface Video {
  id: string;
  title: string;
  channel: string;
  duration: number | null;
}

function formatDuration(seconds: number) {
  const total = Math.floor(seconds);
  return Math.floor(total / 60) + ":" + String(total % 60).padStart(2, "0");
}

export function SongSearch({ sessions, apiUrl, busy, onOpen, onAnalyze }: {
  sessions: Session[];
  apiUrl: string;
  busy: boolean;
  onOpen: (id: string) => void;
  onAnalyze: (id: string) => void;
}) {
  const [input, setInput] = useState("");
  const [request, setRequest] = useState<{ query: string } | null>(null);
  const [videos, setVideos] = useState<Video[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Video | null>(null);
  const term = input.trim();
  const words = term.toLowerCase().split(/\s+/);
  const matches = term ? sessions.filter((session) =>
    words.every((word) => (session.title + " " + (session.description ?? "")).toLowerCase().includes(word))
  ) : [];

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();

    async function search(query: string) {
      try {
        const response = await fetch(apiUrl + "/api/search/youtube?" + new URLSearchParams({ q: query }),
          { signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.detail || "YouTube search failed.");
        if (!controller.signal.aborted) setVideos(data.videos);
      } catch (error) {
        if (!controller.signal.aborted) {
          setError(error instanceof Error && error.message !== "Failed to fetch"
            ? error.message : "Could not reach the Chord X-Ray backend.");
        }
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }

    void search(request.query);
    return () => controller.abort();
  }, [request, apiUrl]);

  return (
    <section aria-labelledby="song-search-title" className="rounded-lg border border-[#45403A] bg-[#1C1A18] p-4 sm:p-6">
      <h1 id="song-search-title" className="text-2xl font-semibold tracking-tight sm:text-3xl">Find a song</h1>
      <form className="mt-4 flex flex-col gap-2 sm:flex-row" onSubmit={(event) => {
        event.preventDefault();
        if (term.length < 2) return;
        setSelected(null);
        setVideos([]);
        setError("");
        setSearching(true);
        setRequest({ query: term });
      }}>
        <label className="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded border border-[#45403A] bg-[#141312] px-3 focus-within:border-[#D4845A]">
          <Search aria-hidden="true" className="h-5 w-5 shrink-0 text-[#D4845A]" />
          <input type="search" maxLength={120} aria-label="Song title or artist"
            className="min-w-0 flex-1 bg-transparent py-2 outline-none placeholder:text-[#968E84]"
            placeholder="Search by song title or artist" value={input}
            onChange={(event) => {
              setInput(event.target.value);
              setRequest(null);
              setSelected(null);
              setVideos([]);
              setSearching(false);
              setError("");
            }} />
        </label>
        <button type="submit" disabled={term.length < 2 || searching}
          className="min-h-12 rounded bg-[#D4845A] px-4 text-sm font-semibold text-[#141312] disabled:opacity-50">
          {searching ? "Searching YouTube…" : "Search YouTube"}
        </button>
      </form>

      {matches.length > 0 && (
        <div className="mt-4">
          <h2 className="mb-2 text-sm font-semibold">Ready to practise</h2>
          <ul className="space-y-2">
            {matches.map((session) => (
              <li key={session.id}>
                <button type="button" onClick={() => onOpen(session.id)}
                  className="flex min-h-11 w-full items-center justify-between gap-3 rounded border border-[#45403A] px-3 text-left hover:border-[#D4845A]">
                  <span>{session.title}</span><ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-[#D4845A]" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && <p role="alert" className="mt-4 text-sm text-[#E6A484]">{error}</p>}
      {request && !searching && !error && (
        <div className="mt-4">
          <h2 className="mb-2 text-sm font-semibold">YouTube results</h2>
          {!videos.length && <p className="text-sm text-[#B4ABA0]">No videos found.</p>}
          <ul className="space-y-2">
            {videos.map((video) => (
              <li key={video.id} className="rounded border border-[#45403A] p-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <a href={"https://www.youtube.com/watch?v=" + video.id} target="_blank" rel="noreferrer"
                      className="break-words text-sm font-semibold hover:underline">{video.title}</a>
                    <p className="text-xs text-[#B4ABA0]">
                      {[video.channel, video.duration == null ? "" : formatDuration(video.duration)].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <button type="button" disabled={busy} aria-expanded={selected?.id === video.id}
                    onClick={() => setSelected(selected?.id === video.id ? null : video)}
                    className="min-h-10 rounded border border-[#45403A] px-3 text-sm hover:border-[#D4845A] disabled:opacity-50">
                    Analyze
                  </button>
                </div>
                {selected?.id === video.id && (
                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#45403A] pt-3">
                    <p className="flex-1 text-sm text-[#B4ABA0]">Continue if you have permission to download and analyze this recording.</p>
                    <button type="button" disabled={busy} onClick={() => { setSelected(null); onAnalyze(video.id); }}
                      className="min-h-10 rounded bg-[#D4845A] px-3 text-sm font-semibold text-[#141312] disabled:opacity-50">
                      Start analysis
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
