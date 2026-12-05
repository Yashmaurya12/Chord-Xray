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

Recorded 2026-12-05 with the Phase 2 code and the same 12 synthetic cases (`--skip-tabs`). The default librosa tracker and chroma/Viterbi decoder were retained. Results match the Phase 0 baseline on the regression metrics:

| Metric | Phase 0 | Phase 2 default | Change |
| --- | ---: | ---: | ---: |
| Key-aware chord root accuracy with bass | 97.87% | 97.87% | 0.00 pp |
| Key-aware root and quality accuracy with bass | 97.81% | 97.81% | 0.00 pp |
| Beat F-measure | 97.42% | 97.42% | 0.00 pp |
| Downbeat F-measure | 99.28% | 99.28% | 0.00 pp |
| Meter accuracy | 100.00% | 100.00% | 0.00 pp |
| Repeat-voted loop match | 100.00% | 100.00% | 0.00 pp |

The run used librosa for all 12 cases. Beat This! and ONNX Runtime are not installed in this environment, and no neural chord checkpoint or independent calibration labels were supplied. Those optional paths therefore were not measured and were not selected as defaults. The raw benchmark report is `phase2-quick.json`; it omits note/transcription metrics just like the Phase 0 quick run.
