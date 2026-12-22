import { expect, test } from "@playwright/test";
import { buildLeadSheetLines } from "../src/lib/leadSheet";
import type { ChordEvent } from "../src/types/analysis";

test("places changes on the sounding word and removes repeated events", () => {
  const chords = [
    { start_sec: 0, end_sec: 1, symbol: "C" },
    { start_sec: 1, end_sec: 2, symbol: "C" },
    { start_sec: 2.5, end_sec: 4, symbol: "Am" },
  ] as ChordEvent[];
  const sheet = buildLeadSheetLines([
    { time: 0, text: "one two three", words: [
      { time: 0, text: "one " }, { time: 1, text: "two " }, { time: 2, text: "three" },
    ] },
    { time: 4, text: "end" },
  ], chords);
  expect(sheet[0].words.map((word) => word.chords)).toEqual([["C"], [], ["Am"]]);
});

test("interpolates line timing and supports lyrics without spaces", () => {
  const sheet = buildLeadSheetLines([{ time: 0, text: "春夏秋冬" }, { time: 4, text: "次" }], [
    { start_sec: 1.2, end_sec: 4, symbol: "G" },
  ] as ChordEvent[]);
  expect(sheet[0].words.map((word) => word.text)).toEqual(["春", "夏", "秋", "冬"]);
  expect(sheet[0].words[1].chords).toEqual(["G"]);
});

test("shows a held chord at the start of each lyric line", () => {
  const sheet = buildLeadSheetLines([
    { time: 1, text: "First line" }, { time: 3, text: "Second line" },
  ], [{ start_sec: 0, end_sec: 6, symbol: "Em" }] as ChordEvent[]);
  expect(sheet[0].words[0].chords).toEqual(["Em"]);
  expect(sheet[1].words[0].chords).toEqual(["Em"]);
});
