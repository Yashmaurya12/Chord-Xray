import { expect, test } from "@playwright/test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TransportBar } from "../src/components/TransportBar";
import { StemMixer } from "../src/components/StemMixer";
import { editHistoryState, foldEffectiveOperations, importTrackEdits } from "../src/lib/editOverlay";
import { buildBarReviewCards, repeatReviewForBar, selectedRepeatTargets } from "../src/lib/barReview";
import { recordCleanPracticePass } from "../src/lib/guidedPractice";
import { SyncClock } from "../src/engine/SyncClock";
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
    isPlaying: false, currentTimeSec: 0, durationSec: 120, bpm: 120, playbackRate: 1,
    instrument: "guitar", loop: { enabled: false, startSec: null, endSec: null },
    onTogglePlay: () => undefined, onSeek: () => undefined, onRateChange: () => undefined,
    onInstrumentChange: () => undefined, onSetLoopA: () => undefined, onSetLoopB: () => undefined,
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
  expect(transport).toContain('aria-label="Show guitar notes" aria-pressed="true"');
  expect(mixer).toContain('role="meter" aria-label="GUITAR level" aria-valuemin="0" aria-valuemax="100" aria-valuenow="65"');
  expect(mixer).toContain('aria-label="GUITAR solo" aria-pressed="false"');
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
