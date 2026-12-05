# Phase 0 baseline

## Scope

Recorded 2026-12-05 from the 12-track deterministic synthetic fixture set using isolated synthetic stems. This is a quick regression baseline, not a measurement of performance on real songs. The `--skip-tabs` run omits Basic Pitch transcription and note metrics.

Command:

```powershell
python -m evaluation.benchmark --skip-tabs --report evaluation/phase0-quick.json
```

## Results

| Metric | Macro average |
| --- | ---: |
| Chord root accuracy, key-aware with bass | 97.87% |
| Chord root and quality accuracy, key-aware with bass | 97.81% |
| Chord root accuracy, key-aware without bass | 97.04% |
| Chord root and quality accuracy, key-aware without bass | 96.98% |
| Legacy chord root accuracy | 98.19% |
| Legacy chord root and quality accuracy | 83.27% |
| Beat F-measure (70 ms tolerance) | 97.42% |
| Downbeat F-measure (70 ms tolerance) | 99.28% |
| Meter accuracy | 100.00% |
| Legacy exact loop match | 83.33% |
| Repeat-voted loop match | 100.00% |

## Average stage times

Times below are seconds per synthetic case on the machine used for this run. First-case library warmup affects the legacy analyzer average.

| Stage | Average seconds |
| --- | ---: |
| Synthetic fixture generation | 0.065 |
| Legacy analysis | 0.454 |
| Rhythm | 0.217 |
| Harmony | 0.397 |
| Arrangement | 0.0015 |

The current quick report is `phase0-quick.json`. Full-run note/transcription metrics can be collected by omitting `--skip-tabs`; runtime depends on installed inference backends and hardware.

## Real-world baseline status

Two user-supplied local MP3s were run through the full audio pipeline in smoke-only mode. They had no independent reference labels, so these are processing outputs, not accuracy results.

| Anonymous input | Duration | Tempo estimate | Meter | Estimated key | Separation | Rhythm/chord/arrangement | Total |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| Local song 1 | 296.24 s | 89.1 BPM | 4/4 | E major | 109.19 s | 11.27 s | 121.78 s |
| Local song 2 | 299.45 s | 89.1 BPM | 4/4 | A major | 110.03 s | 6.81 s | 117.24 s |

The ignored local report is `real-two-song-smoke.json`; its ignored local manifest is `local-two-song-smoke.json`. Real-data accuracy remains pending independent chord, beat, downbeat, and meter labels. `dataset.py` validates the documented local JSON manifest format; `full_benchmark.py` runs local normalization, separation, rhythm/chord analysis, and computes metrics for labels present. Public annotation sets such as Isophonics or JAAH must be converted to this normalized format; dataset-specific adapters are not included. The smoke run did not download or redistribute audio.

## Interpretation

These numbers are measured on clean, generated, isolated stems. They should not be compared directly with real mixed recordings, and they do not measure source-separation quality, browser behavior, exact fret/string fingering, or confidence calibration. Later phases should rerun the same synthetic command and, once user-owned labeled tracks are available, report a separate real-data result alongside this baseline.

## Phase 2 comparison

The initial Phase 2 run (`phase2-quick.json`) accidentally left the old libraries as defaults. The corrected run below uses Beat This! for all 12 cases and CREMA ONNX as the primary chord scorer, with the chroma/Viterbi path available as fallback. The beat tracker also uses a percussive accent check to correct a one-beat downbeat phase error when the onset evidence is clear.

| Metric | Phase 0 | Corrected Phase 2 | Change |
| --- | ---: | ---: | ---: |
| Key-aware chord root accuracy with bass | 97.87% | 96.94% | -0.93 pp |
| Key-aware root and quality accuracy with bass | 97.81% | 94.73% | -3.08 pp |
| Beat F-measure | 97.42% | 99.82% | +2.40 pp |
| Downbeat F-measure | 99.28% | 97.28% | -2.00 pp |
| Meter accuracy | 100.00% | 100.00% | 0.00 pp |
| Repeat-voted loop match | 100.00% | 91.67% | -8.33 pp |

The model-led result improves beat tracking and retains perfect meter accuracy, while the synthetic chord and repeat-loop metrics regress. The synthetic set is deliberately simple and does not represent mixed commercial songs, but these results are not evidence of a general chord-accuracy gain. The corrected default follows the requested backend selection; real-world labeled evaluation is still needed. The raw corrected report is `phase2-primary.json`; as with Phase 0, `--skip-tabs` omits note/transcription metrics.

## Phase 3 real-song chord check

Recorded 2026-12-05 using the existing cached analyses and separated stems for three real recordings. No synthetic fixtures were used. CREMA was run on the accompaniment stem, the full mix, or both, then its posteriors were averaged. References came from online chord charts:

- Zaalima's cached 2:52 recording: chord vocabulary listed by [ChordU](https://chordu.com/artist-chords-harshdeep-arijit-singh).
- Perfect: core chords listed for the official music video by [Mazmazika](https://www.mazmazika.com/chordanalyzer/ed-sheeran-songs/perfect-chords).
- How to Save a Life: bars 21–32 from [GrooveSheet's full-mix chart](https://www.groovesheet.net/explore/how-to-save-a-life-the-fray-85f650b2/chords). A timing offset was searched because the cached video and chart durations differ.

| Track | Reference scope | Accompaniment stem | Full mix | Full mix + stem |
| --- | --- | ---: | ---: | ---: |
| How to Save a Life | Root/quality accuracy, 12 timed bars | 25.53% | 37.28% | 37.61% |
| Zaalima | Listed chord vocabulary precision | 100.00% | 98.04% | 100.00% |
| Perfect | Core chord vocabulary precision | 99.63% | 100.00% | 100.00% |

This supports combining full-mix and accompaniment evidence: it improved the timed How to Save a Life excerpt and retained the listed chord sets on the other two tracks. The How to Save a Life score remains low. Zaalima and Perfect are vocabulary-only checks, not time-aligned accuracy, and the online charts are not independent human annotations. This small set does not establish general real-song accuracy. The local report is `real-cached-chord-results.json` (ignored by Git); rerun with `python -m evaluation.cached_real_chord_sweep` from `backend`.
