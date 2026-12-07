import { expect, test } from "@playwright/test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { TransportBar } from "../src/components/TransportBar";
import { StemMixer } from "../src/components/StemMixer";
import { editHistoryState, foldEffectiveOperations, importTrackEdits } from "../src/lib/editOverlay";
import { buildBarReviewCards, repeatReviewForBar, selectedRepeatTargets } from "../src/lib/barReview";
import { recordCleanPracticePass } from "../src/lib/guidedPractice";
import { SyncClock } from "../src/engine/SyncClock";
import { AudioEngine } from "../src/engine/AudioEngine";
import { isMetronomeDownbeat, secondsPerBeat, shouldResyncStem, shouldScheduleMetronomeClick } from "../src/engine/audioTiming";
import { estimateTapTempo } from "../src/lib/tapTempo";
import { chordPitchClasses, estimateMidiPitch, matchesExpectedPitch } from "../src/lib/micScoring";
import { findHardChordChanges } from "../src/lib/chordTrainer";
import { simplifyChord } from "../src/components/ChordProgression";
import { getChord, renderChordSVG } from "../src/lib/chordDatabase";
import { isChordWithinNextBeat } from "../src/lib/chordPreview";
import { formatTabRhythm, getTabRhythmPosition } from "../src/lib/tabRhythm";
import { parseTabTechnique } from "../src/lib/tabTechniques";
import { nextTabNoteIndex } from "../src/lib/tabKeyboard";
import { renderChordPro } from "../src/lib/chordProExport";
import { buildLeadSheetLines, groupLeadSheetChords } from "../src/lib/leadSheet";
import { createMidiFile } from "../src/lib/midiExport";
import { renderMusicXML } from "../src/lib/musicXmlExport";
import { addPracticeTime, emptyPracticeProgress, exportPracticeProgress, importPracticeProgress, mergePracticeProgress, recordLoopCompletions, recordPassRating } from "../src/lib/practiceProgress";
import type { TrackAnalysis } from "../src/types/analysis";

test("append-only undo and redo fold restores the whole edit group", () => {
  const operations = [
    { opId: "chord-1", groupId: "edit-group", type: "chord.set", createdAt: "1", payload: { symbol: "C" } },
    { opId: "tab-1", groupId: "edit-group", type: "tab.set", createdAt: "2", payload: { note: null } },
    { opId: "undo-1", groupId: "history-1", type: "history.undo", createdAt: "3", payload: { targetGroupId: "edit-group" } },
    { opId: "redo-1", groupId: "history-2", type: "history.redo", createdAt: "4", payload: { targetUndoOpId: "undo-1" } },
  ] as const;

  expect(foldEffectiveOperations([...operations] as never).map((operation) => operation.opId))
    .toEqual(["chord-1", "tab-1"]);
  expect(foldEffectiveOperations([...operations.slice(0, 3)] as never)).toEqual([]);
});

test("history exposes the latest undo group and clears redo after a new edit", () => {
  const operations = [
    { opId: "chord-1", groupId: "edit-group", type: "chord.set", createdAt: "1", payload: { symbol: "C" } },
    { opId: "undo-1", groupId: "history-1", type: "history.undo", createdAt: "2", payload: { targetGroupId: "edit-group" } },
  ] as const;
  const state = editHistoryState([...operations] as never);
  expect(state.undoGroupId).toBeUndefined();
  expect(state.redoUndoOpId).toBe("undo-1");
  expect(state.entries[0]).toMatchObject({ groupId: "edit-group", active: false });

  const afterNewEdit = editHistoryState([...operations,
    { opId: "loop-1", groupId: "loop-group", type: "loop.set", createdAt: "3", payload: { enabled: true } },
  ] as never);
  expect(afterNewEdit.undoGroupId).toBe("loop-group");
  expect(afterNewEdit.redoUndoOpId).toBeUndefined();
});

test("bar review uses weighted raw confidence and stores only reviewed repeat time ranges", () => {
  const analysis = {
    meta: { duration_sec: 8, time_signature: "4/4" },
    beats: [0, .5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5],
    bar_boundaries: [0, 2, 4, 6, 8],
    chords: [
      { start_sec: 0, end_sec: 1, symbol: "Am", confidence: .6, raw_confidence: .6, alternatives: ["C", "F", "G", "Dm"] },
      { start_sec: 1, end_sec: 2, symbol: "F", confidence: .9, raw_confidence: .9, alternatives: ["Am", "G"] },
      { start_sec: 2, end_sec: 4, symbol: "F", confidence: .8, alternatives: ["C", "Am"] },
      { start_sec: 4, end_sec: 6, symbol: "Am", confidence: .7, alternatives: ["C", "G"] },
      { start_sec: 6, end_sec: 8, symbol: "F", confidence: .8, alternatives: ["C", "Am"] },
    ],
    arrangement: {
      progression: [{ bar: 0, chord: "Am", shape: "Am" }, { bar: 1, chord: "F", shape: "F" }],
      loop_length_bars: 2, repeat_starts: [0, 2], sections: [], section_occurrences: [],
    },
  } as unknown as TrackAnalysis;

  const cards = buildBarReviewCards(analysis, analysis.chords);
  const repeatContext = repeatReviewForBar(analysis, 0, analysis.chords);
  expect(cards[0]).toMatchObject({ confidence: .75, confidenceKind: "raw", alternatives: ["C", "F", "G"] });
  expect(repeatContext?.targets).toEqual([
    { barIndex: 0, startSec: 0, endSec: 1 },
    { barIndex: 2, startSec: 4, endSec: 6 },
  ]);
  expect(selectedRepeatTargets(repeatContext!, [2])).toEqual([{ barIndex: 2, startSec: 4, endSec: 6 }]);
});

test("bar review data fits three saved song analyses", () => {
  const trackIds = [
    "3269f1360b8d434c6f442aeb62cd0bd1b731169ddc7c460b1220e70132420ae9", // Perfect
    "1ac1eaa627efd95e5f6bf06eececcaaeb32b1db8b167b99efca774cd9e35ccdd", // You Found Me
    "3c6f9110ff68a73eec3012c9d9f58047976bc393e8c185fe78d1320e384245f4", // How to Save a Life
  ];
  const analyses = trackIds.flatMap((trackId) => {
    const path = resolve(process.cwd(), "../backend/app/storage/cache", trackId, "analysis.json");
    return existsSync(path) ? [JSON.parse(readFileSync(path, "utf8")) as TrackAnalysis] : [];
  });
  test.skip(analyses.length !== trackIds.length, "The three local cached song analyses are not all present.");

  for (const analysis of analyses) {
    const cards = buildBarReviewCards(analysis, analysis.chords);
    expect(cards).toHaveLength(Math.max(0, (analysis.bar_boundaries?.length ?? 0) - 1));
    expect(cards.every((card) => card.alternatives.length <= 3 && card.confidenceKind !== undefined)).toBe(true);
    expect(Array.isArray(analysis.arrangement?.sections ?? [])).toBe(true);
    for (const [start, end] of analysis.arrangement?.section_ranges ?? []) {
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      expect(end).toBeLessThanOrEqual(cards.length);
    }
  }
});

test("guided practice raises speed only after the configured clean-pass count", () => {
  const firstPass = recordCleanPracticePass(0.6, 0, 2, 0.05);
  expect(firstPass).toEqual({ cleanPasses: 1, playbackRate: 0.6, advanced: false, finished: false });
  const secondPass = recordCleanPracticePass(firstPass.playbackRate, firstPass.cleanPasses, 2, 0.05);
  expect(secondPass).toEqual({ cleanPasses: 0, playbackRate: 0.65, advanced: true, finished: false });
  const lastStep = recordCleanPracticePass(0.98, 0, 1, 0.05);
  expect(lastStep).toMatchObject({ playbackRate: 1, advanced: true, finished: true });
});

test("sync clock marks an A-B loop wrap for guided pass review", () => {
  let audioTime = 0;
  const clock = new SyncClock();
  clock.attachContext({ get currentTime() { return audioTime; } } as AudioContext);
  clock.setDuration(8);
  clock.setLoop({ enabled: true, startSec: 2, endSec: 4 });
  clock.play(2);
  audioTime = 2.1;
  expect(clock.tick()).toEqual({ timeSec: 2, looped: true, ended: false });
});

test("AudioContext time keeps stems, fretboard clock, and scheduled clicks aligned", () => {
  let audioTime = 0;
  const clock = new SyncClock();
  clock.attachContext({ get currentTime() { return audioTime; } } as AudioContext);
  clock.setDuration(600);
  clock.setPlaybackRate(.8);
  clock.play(0);
  audioTime = 300;
  const masterTime = clock.getTrackTime();
  expect(masterTime).toBeCloseTo(240);

  const stemTimes = [masterTime + .025, masterTime + .4, masterTime - .11, masterTime + .05];
  const corrected = stemTimes.map((time) => shouldResyncStem(time, masterTime) ? masterTime : time);
  expect(corrected.filter((time, index) => time !== stemTimes[index])).toHaveLength(2);
  expect(Math.max(...corrected.map((time) => Math.abs(time - masterTime)))).toBeLessThanOrEqual(.06);

  const clicks: number[] = [];
  const interval = secondsPerBeat(120);
  let nextClick = .04;
  for (let audioTime = 0; audioTime <= 2; audioTime += .025) {
    while (shouldScheduleMetronomeClick(nextClick, audioTime)) {
      clicks.push(nextClick);
      nextClick += interval;
    }
  }
  expect(clicks.slice(0, 4)).toEqual([.04, .54, 1.04, 1.54]);
  expect(isMetronomeDownbeat(0)).toBe(true);
  expect(isMetronomeDownbeat(1)).toBe(false);
});

test("AudioWorklet transposition updates every loaded stem and refuses a partial worklet graph", () => {
  const engine = new AudioEngine();
  const applied: number[] = [];
  const makeChannel = () => ({ pitch: { parameters: new Map([["semitones", {
    setValueAtTime: (value: number) => applied.push(value),
  }]]) } });
  const internal = engine as unknown as { ctx: AudioContext | null; channels: Record<string, unknown> };
  internal.ctx = { currentTime: 7 } as AudioContext;
  internal.channels = { guitar: makeChannel(), bass: makeChannel() };
  expect(engine.setTranspose(3)).toBe(true);
  expect(applied).toEqual([3, 3]);
  internal.channels = { guitar: makeChannel(), bass: { pitch: undefined } };
  expect(engine.setTranspose(-2)).toBe(false);
});

test("tap tempo uses the middle tap spacing and waits for enough taps", () => {
  expect(estimateTapTempo([0, 500])).toBeNull();
  expect(estimateTapTempo([0, 500, 1000, 1900, 2400])).toBe(120);
});

test("simplify mode reduces extensions to playable major and minor triads", () => {
  expect(simplifyChord("Cmaj7")).toBe("C");
  expect(simplifyChord("Am7")).toBe("Am");
  expect(simplifyChord("G7")).toBe("G");
  expect(simplifyChord("F#m9")).toBe("F#m");
});

test("practice progress stores loop ratings and safely checks JSON song identity", () => {
  const started = addPracticeTime(emptyPracticeProgress("track-a"), 9);
  const looped = recordLoopCompletions(started, 12, 20, 2);
  const clean = recordPassRating(looped, 12, 20, true);
  const missed = recordPassRating(clean, 12, 20, false);
  expect(missed).toMatchObject({ practiceSeconds: 9, completedLoops: 2, cleanPasses: 1,
    missedPasses: 1, currentStreak: 0, bestStreak: 1 });
  expect(importPracticeProgress(exportPracticeProgress(missed), "track-a")).toEqual(missed);
  expect(() => importPracticeProgress(exportPracticeProgress(missed), "track-b")).toThrow("different song");
  expect(mergePracticeProgress(emptyPracticeProgress("track-a"), missed)).toEqual(missed);
});

test("left-handed chord charts mirror the string order and preview opens one beat early", () => {
  const cShape = getChord("C")[0];
  expect(renderChordSVG(cShape)).toContain('<circle cx="195" cy="50" r="5"');
  expect(renderChordSVG(cShape, { leftHanded: true })).toContain('<circle cx="45" cy="50" r="5"');
  expect(isChordWithinNextBeat(4, 4.5, 120)).toBe(true);
  expect(isChordWithinNextBeat(4, 4.51, 120)).toBe(false);
  expect(isChordWithinNextBeat(4, 3.9, 120)).toBe(false);
});

test("tab rhythm display maps note starts and durations onto the beat and bar grid", () => {
  const beats = [0, .5, 1, 1.5, 2, 2.5, 3, 3.5, 4];
  const bars = [0, 2, 4];
  expect(formatTabRhythm(getTabRhythmPosition(.5, 1, beats, bars, "4/4")))
    .toBe("Bar 1 · Beat 2 · quarter");
  expect(formatTabRhythm(getTabRhythmPosition(.75, 1, beats, bars, "4/4")))
    .toBe("Bar 1 · Beat 2 & · eighth");
  expect(formatTabRhythm(getTabRhythmPosition(2, 3, beats, bars, "4/4")))
    .toBe("Bar 2 · Beat 1 · half");
});

test("tab editor accepts the supported guitar articulations and clears them explicitly", () => {
  expect(parseTabTechnique("bend")).toBe("bend");
  expect(parseTabTechnique("slide")).toBe("slide");
  expect(parseTabTechnique("hammer-on")).toBe("hammer-on");
  expect(parseTabTechnique("pull-off")).toBe("pull-off");
  expect(parseTabTechnique("")).toBeNull();
  expect(parseTabTechnique("execute")).toBeUndefined();
});

test("tab note keyboard navigation stays within the nearby note list", () => {
  expect(nextTabNoteIndex(1, "ArrowRight", 3)).toBe(2);
  expect(nextTabNoteIndex(1, "ArrowDown", 3)).toBe(2);
  expect(nextTabNoteIndex(1, "ArrowLeft", 3)).toBe(0);
  expect(nextTabNoteIndex(0, "ArrowLeft", 3)).toBe(0);
  expect(nextTabNoteIndex(0, "End", 3)).toBe(2);
  expect(nextTabNoteIndex(2, "Home", 3)).toBe(0);
  expect(nextTabNoteIndex(0, "Escape", 3)).toBeNull();
});

test("ChordPro export places the effective chord timeline over timed lyric words", () => {
  const chords = [
    { start_sec: 0, end_sec: 1, symbol: "C", confidence: 1 },
    { start_sec: 1, end_sec: 2, symbol: "F#m", confidence: 1 },
    { start_sec: 2, end_sec: 3, symbol: "Am", confidence: 1 },
  ] as never;
  const text = renderChordPro("A Song", 2, [
    { time: 0, section: "Verse", text: "Hello world", words: [{ time: 0, text: "Hello " }, { time: 1, text: "world" }] },
    { time: 2, section: "Verse", text: "Again", words: [{ time: 2, text: "Again" }] },
  ], chords);
  expect(text).toContain("{title: A Song}\n{capo: 2}");
  expect(text).toContain("[C]Hello [F#m]world");
  expect(text).toContain("[Am]Again");
  expect(renderChordPro("Instrumental", 0, [], chords)).toContain("[C] [F#m] [Am]");
});

test("print lead sheet aligns chord names to lyric words and groups instrumental chords", () => {
  const chords = [
    { start_sec: 0, end_sec: 1, symbol: "C", confidence: 1 },
    { start_sec: 1, end_sec: 2, symbol: "G", confidence: 1 },
    { start_sec: 2, end_sec: 3, symbol: "Am", confidence: 1 },
  ] as never;
  const lines = buildLeadSheetLines([
    { time: 0, section: "Verse", text: "Hello world", words: [{ time: 0, text: "Hello " }, { time: 1, text: "world" }] },
    { time: 2, section: "Verse", text: "Again", words: [{ time: 2, text: "Again" }] },
  ], chords);
  expect(lines[0].words).toEqual([
    { text: "Hello ", chords: ["C"] }, { text: "world", chords: ["G"] },
  ]);
  expect(lines[1].words[0]).toEqual({ text: "Again", chords: ["Am"] });
  expect(groupLeadSheetChords(chords, 2)).toEqual([["C", "G"], ["Am"]]);
});

test("MIDI export writes a standard file with meter, chord, and edited note events", () => {
  const midi = createMidiFile("Demo", 120, "3/4", [
    { start_sec: 0, end_sec: 1, symbol: "C", confidence: 1 },
  ] as never, [{ id: "edit-1", start_sec: .5, end_sec: 1, midi: 64, velocity: .8 } as never]);
  const ascii = String.fromCharCode(...midi);
  expect(ascii.slice(0, 4)).toBe("MThd");
  expect(ascii.slice(14, 18)).toBe("MTrk");
  expect(ascii).toContain(String.fromCharCode(0xff, 0x58, 0x04, 0x03, 0x02, 24, 8));
  expect(ascii).toContain(String.fromCharCode(0x90, 48, 74));
  expect(ascii).toContain(String.fromCharCode(0x90, 64, 102));
  expect(ascii).toContain(String.fromCharCode(0x80, 64, 0));
});

test("MusicXML export places capo, edited chords, and timed words in the matching bars", () => {
  const xml = renderMusicXML("Song & Practice", 120, "4/4", 2, [0, 2, 4], 4, [
    { start_sec: 0, end_sec: 1, symbol: "C", confidence: 1 },
    { start_sec: 1, end_sec: 2, symbol: "F#m", confidence: 1 },
    { start_sec: 2, end_sec: 4, symbol: "Am", confidence: 1 },
  ] as never, [
    { time: 1, text: "hello", section: "Verse", words: [{ time: 1, text: "hello" }] },
  ]);
  expect(xml).toContain("<work-title>Song &amp; Practice</work-title>");
  expect(xml).toContain("<beats>4</beats><beat-type>4</beat-type>");
  expect(xml).toContain("<words>Capo 2</words>");
  expect(xml).toContain("<root-step>F</root-step><root-alter>1</root-alter>");
  expect(xml).toContain("<kind text=\"F#m\">minor</kind><offset>960</offset>");
  expect(xml).toContain("<words>hello</words>");
  expect(xml).toContain("<measure number=\"2\">");
});

test("transport and mixer render accessible names, states, and level values", () => {
  const transport = renderToStaticMarkup(React.createElement(TransportBar, {
    isPlaying: false, currentTimeSec: 0, durationSec: 120, playbackRate: 1,
    loop: { enabled: false, startSec: null, endSec: null },
    onTogglePlay: () => undefined, onSeek: () => undefined, onRateChange: () => undefined,
    onSetLoopA: () => undefined, onSetLoopB: () => undefined,
    onLoopStartChange: () => undefined, onLoopEndChange: () => undefined, countIn: false, onCountInChange: () => undefined,
    onToggleLoop: () => undefined, onClearLoop: () => undefined,
  }));
  const mixer = renderToStaticMarkup(React.createElement(StemMixer, {
    isolatedGuitar: true,
    mixer: Object.fromEntries(["vocals", "guitar", "bass", "drums", "other", "piano"].map((key) =>
      [key, { gain: 1, muted: false, solo: false }])) as never,
    levels: Object.fromEntries(["vocals", "guitar", "bass", "drums", "other", "piano"].map((key) => [key, .25])) as never,
    availableStems: ["guitar"], onChange: () => undefined,
  }));
  expect(transport).toContain('aria-label="Start playback"');
  expect(transport).toContain('aria-label="Toggle A-B loop" aria-pressed="false"');
  expect(transport).not.toContain('aria-label="Show guitar notes"');
  expect(mixer).toContain('role="meter" aria-label="GUITAR level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="65"');
  expect(mixer).toContain('aria-label="GUITAR solo" aria-pressed="false"');
});

test("offline worker caches analyzed tracks and returns byte ranges for saved stems", async () => {
  const listeners = new Map<string, (event: any) => void>();
  const cacheMap = new Map<string, Map<string, Response>>();
  const keyOf = (request: Request | string) => typeof request === "string" ? request : request.url;
  const caches = {
    async open(name: string) {
      if (!cacheMap.has(name)) cacheMap.set(name, new Map());
      const values = cacheMap.get(name)!;
      return {
        async match(request: Request | string) { return values.get(keyOf(request))?.clone(); },
        async put(request: Request | string, response: Response) { values.set(keyOf(request), response.clone()); },
        async keys() { return [...values.keys()].map((url) => new Request(url)); },
        async delete(request: Request | string) { return values.delete(keyOf(request)); },
      };
    },
    async keys() { return [...cacheMap.keys()]; },
    async delete(name: string) { return cacheMap.delete(name); },
  };
  const self = { location: { origin: "https://studio.example" }, clients: { claim: async () => undefined },
    addEventListener: (name: string, callback: (event: any) => void) => listeners.set(name, callback),
    skipWaiting: async () => undefined };
  let online = true;
  const workerSource = readFileSync(resolve(process.cwd(), "public", "service-worker.js"), "utf8");
  runInNewContext(workerSource, { self, caches, Request, Response, Headers, URL, Map, Set, Promise,
    fetch: async () => online ? new Response("{\"track_id\":\"song-hash\"}") : Promise.reject(new Error("offline")) });

  const send = async (request: Request) => {
    let pending: Promise<Response> | undefined;
    const waits: Promise<unknown>[] = [];
    listeners.get("fetch")!({ request, respondWith: (response: Promise<Response>) => { pending = response; },
      waitUntil: (promise: Promise<unknown>) => waits.push(promise) });
    const response = await pending!;
    await Promise.all(waits);
    return response;
  };

  const analysisRequest = new Request("https://api.example/api/tracks/song-hash/analysis");
  expect(await (await send(analysisRequest)).text()).toContain("song-hash");
  online = false;
  expect(await (await send(analysisRequest)).text()).toContain("song-hash");

  const stemUrl = "https://api.example/api/tracks/song-hash/stems/guitar.mp3";
  const stemCache = await caches.open("chord-xray-pwa-v1-stems");
  await stemCache.put(stemUrl, new Response("0123456789", { headers: { "Content-Type": "audio/mpeg" } }));
  const ranged = await send(new Request(stemUrl, { headers: { Range: "bytes=2-5" } }));
  expect(ranged.status).toBe(206);
  expect(ranged.headers.get("Content-Range")).toBe("bytes 2-5/10");
  expect(await ranged.text()).toBe("2345");
});

test("local mic scoring accepts chord tones and prefers available note targets", () => {
  expect(chordPitchClasses("C")).toEqual([0, 4, 7]);
  expect(matchesExpectedPitch(64, "C")).toBe(true);
  expect(matchesExpectedPitch(66, "C")).toBe(false);
  expect(matchesExpectedPitch(67, "C", [64, 67])).toBe(true);
  expect(matchesExpectedPitch(69, "C", [64, 67])).toBe(false);
});

test("local mic pitch estimator identifies a clear guitar-range tone", () => {
  const sampleRate = 48000;
  const samples = Float32Array.from({ length: 4096 }, (_, index) =>
    Math.sin(2 * Math.PI * 220 * index / sampleRate));
  expect(estimateMidiPitch(samples, sampleRate)?.midi).toBe(57);
  const lowE = Float32Array.from({ length: 4096 }, (_, index) =>
    Math.sin(2 * Math.PI * 41.2 * index / sampleRate));
  expect(estimateMidiPitch(lowE, sampleRate)?.midi).toBe(28);
});

test("chord trainer ranks playable changes and builds a two-bar drill loop", () => {
  const chords = [
    { start_sec: 0, end_sec: 1, symbol: "C" },
    { start_sec: 1, end_sec: 2, symbol: "G" },
    { start_sec: 2, end_sec: 3, symbol: "C" },
    { start_sec: 3, end_sec: 4, symbol: "G" },
  ];
  const changes = findHardChordChanges(chords as never, 120, "4/4", 8);
  const repeated = changes.find((change) => change.from === "C" && change.to === "G");
  expect(repeated).toMatchObject({ occurrences: 2, startSec: 0, endSec: 3, atSec: 1 });
  expect(repeated?.shapeDistance).toBeGreaterThan(0);
});

test("edit import rejects a mismatched audio hash", async () => {
  const file = JSON.stringify({ schemaVersion: 1, audioHash: "b".repeat(64), revision: 0, operations: [] });
  await expect(importTrackEdits(file, "a".repeat(64))).rejects.toThrow("does not match this track");
});

test("undo operation remains saved after a browser reload", async ({ page }) => {
  await page.goto("/studio/demo");
  const audioHash = "reload-history-test";
  await page.evaluate(async (hash) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("chord-xray-edit-overlay", 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("tracks")) request.result.createObjectStore("tracks", { keyPath: "audioHash" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("tracks", "readwrite");
      tx.objectStore("tracks").put({ schemaVersion: 1, audioHash: hash, revision: 2, legacyUnapplied: [], operations: [
        { opId: "edit-1", groupId: "edit-group", type: "chord.set", createdAt: "1", payload: { symbol: "C" } },
        { opId: "undo-1", groupId: "undo-group", type: "history.undo", createdAt: "2", payload: { targetGroupId: "edit-group" } },
      ] });
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, audioHash);

  await page.reload();
  const operations = await page.evaluate(async (hash) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("chord-xray-edit-overlay", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = await new Promise<{ operations: unknown[] }>((resolve, reject) => {
      const tx = db.transaction("tracks", "readonly");
      const request = tx.objectStore("tracks").get(hash);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return record.operations;
  }, audioHash);
  expect(operations.map((operation) => (operation as { opId: string }).opId)).toEqual(["edit-1", "undo-1"]);
  expect(foldEffectiveOperations(operations as never)).toEqual([]);
});

test("two browser tabs append without clobbering the shared edit record", async ({ browser }) => {
  const context = await browser.newContext();
  const first = await context.newPage();
  const second = await context.newPage();
  await Promise.all([first.goto("/studio/demo"), second.goto("/studio/demo")]);

  const appendInTransaction = async (page: typeof first, opId: string) => page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("chord-xray-edit-overlay", 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("tracks")) request.result.createObjectStore("tracks", { keyPath: "audioHash" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("tracks", "readwrite");
      const store = tx.objectStore("tracks");
      const request = store.get("two-tab-track");
      request.onsuccess = () => {
        const current = request.result ?? { schemaVersion: 1, audioHash: "two-tab-track", revision: 0, operations: [], legacyUnapplied: [] };
        current.operations.push({ opId: id, groupId: id, type: "loop.set", createdAt: new Date().toISOString(),
          anchor: { startSec: 1, endSec: 2, toleranceBeats: .5 }, payload: { startSec: 1, endSec: 2, enabled: true } });
        current.revision += 1;
        store.put(current);
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, opId);

  await Promise.all([appendInTransaction(first, "tab-a"), appendInTransaction(second, "tab-b")]);
  const record = await first.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("chord-xray-edit-overlay", 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const value = await new Promise<any>((resolve, reject) => {
      const tx = db.transaction("tracks", "readonly");
      const request = tx.objectStore("tracks").get("two-tab-track");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return value;
  });
  expect(record.revision).toBe(2);
  expect(record.operations.map((operation: { opId: string }) => operation.opId).sort()).toEqual(["tab-a", "tab-b"]);
  await context.close();
});
