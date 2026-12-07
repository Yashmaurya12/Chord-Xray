# Chord X-Ray

Chord X-Ray is a browser based song analysis and guitar practice studio. Import a recording, separate its main audio parts, inspect a playable chord progression, and practise guitar and bass notes against synchronized audio.

## What it does

### Import and find recordings

- Search YouTube by song title or artist and choose a result to analyze.
- Upload `MP3`, `WAV`, `FLAC`, or `M4A` audio, or submit a direct YouTube URL.
- Reopen analyzed recordings from the local track list.
- See analysis job progress and receive an error if processing cannot finish.

YouTube search and downloading require network access and the backend's `yt-dlp` package. Audio conversion and separation require FFmpeg. Only analyze recordings you have permission to use.

### Separate and analyze audio

- Separate audio into vocals, accompaniment/guitar, bass, and drums stems with Demucs.
- Optionally use the six-stem `htdemucs_6s` model to isolate guitar. The four-channel mixer uses that isolated guitar stem when present; piano and other accompaniment from the six-stem model are not included in the four-channel mix.
- Estimate tempo, beats, meter (3/4 or 4/4), bar boundaries, and reference pitch.
- Estimate the key from chroma profiles and duration-weighted chord roots/qualities. The analysis response keeps both estimates (`chroma_key`, `chord_key`) and labels the selected key source; chord evidence replaces chroma only when its fit and score margin are strong.
- Decode chord names using guitar and bass chroma, then smooth the sequence with a Viterbi decoder.
- Smooth chord evidence into playable bar and half-bar slots. Standard chord vocabulary favors triads, common sevenths, and suspended chords; the `full` vocabulary is also biased toward simpler forms.
- Transcribe polyphonic guitar and bass notes, verify guitar attacks against the rhythm stem, and assign playable string/fret positions.
- Save analyses and separated stems in a local cache keyed by the source audio's SHA-256 hash. Reanalysis replaces a cached analysis only after a new analysis succeeds.

### Build a progression and practice loop

- Open the progression-first practice view with bar cards, capo-relative shapes, loop/repeat fit, and a confidence indicator.
- Segment longer songs using bar-synchronous chord, chroma, and energy changes, then vote on 2-, 4-, or 8-bar loop candidates within each section.
- Show a best-fit playable suggestion when repeats are uncertain and label it as low confidence. Use **Original** or **Show full detail** to inspect the underlying chord timeline.
- Compare capo positions from fret 0 through 7, favoring open chord shapes and penalizing harder barre shapes. The recommended capo appears in the arrangement and can be changed in the studio.
- Loop an entire section with **Loop Section** or set an A–B loop from the playhead.
- Use guided practice to start a loop at a selected slow speed, mark completed passes clean or missed, and automatically step the speed up after a configurable clean-pass count.
- Drill the hardest capo-relative chord changes in a short loop with the metronome enabled.
- Track time spent practicing, loop passes, clean/missed passes, and streaks on this device; export or import a song-matched progress JSON backup.
- Switch current, library, trainer, and upcoming chord diagrams to a left-handed view. A brief animated chord diagram appears during the beat before the next change; reduced-motion settings disable the animation.
- Switch between simplified triads/easier capo-relative shapes and the full estimated chord voicings. Turning on **Simplify** selects the recommended capo; you can still change it afterward.
- Edit chord names in a progression and apply the correction to matching repeats. These edits are saved in the browser for that track.
- View a detected strumming pattern on an eighth-note count: `1 & 2 & 3 & 4 &` in 4/4 or `1 & 2 & 3 &` in 3/4. The slots show downstroke (`D`/`↓`), upstroke (`U`/`↑`), muted/percussive transient (`x`/`×`), or rest (`-`). When evidence is inconclusive, the studio uses a canonical suggested pattern.
- Use the optional low-volume synthesized chord guide to compare a progression with the original audio.
- Open **Play Along** for a separate chord grid, lyrics when a matching time-synced lyric source is available, and a strumming pattern preview.
- Export the current edited chord timeline and timed lyrics as a ChordPro `.cho` file, including the selected capo.
- Print a lead sheet with chord symbols above timed lyric words and capo-relative chord diagrams; choose **Save as PDF** in the browser print dialog.
- Export MIDI with the corrected chord progression and edited/transposed guitar notes, plus the song tempo and meter.
- Export a MusicXML chord-and-lyric lead sheet with bar positions, capo, tempo, and time signature for notation software.
- Use keyboard focus indicators, screen-reader labels and states for transport/mixer controls, system reduced-motion preferences, and the operating system's high-contrast/forced-color mode.
- Follow the device's light/dark preference, with larger touch targets for 768–1023px tablet layouts.

### Listen and view notes

- Play or pause synchronized stems, seek, adjust stem volume, mute or solo stems, and view level meters.
- Slow playback from `0.5x` to `1.0x` with pitch-preserving audio where the browser supports it.
- Transpose stems and notation together with an AudioWorklet (requires HTTPS or localhost and browser AudioWorklet support).
- Use the count-in, A–B looping, and studio keyboard shortcuts: `Space` play/pause, `A` set loop start, `B` set loop end, and `L` toggle looping.
- Install Chord X-Ray as a browser app where supported. Its service worker caches the app shell, analyzed track list/results, static files, and stems for up to 10 recently opened tracks; the offline banner explains that only saved tracks can reopen without a connection.
- Run the independent metronome while audio is playing or paused, tap in a tempo, and apply a tempo override to an uploaded track's beat grid. The app rebuilds the derived chords and strumming from cached stems without changing the base analysis.
- Correct a cached song's beat grid in the studio: choose 3/4 or 4/4, select beat 1, and drag bar lines. Saving rebuilds chords, sections, and strumming from the existing separated stems without repeating separation.
- View guitar or bass notes on a scrolling, high-DPI fretboard synchronized to the Web Audio clock.
- Opt in to local microphone pitch/onset feedback with a per-bar hit/miss heatmap and timing calibration. Audio is not recorded or uploaded.
- Edit guitar tab notes by moving, adding, removing, or changing a note's string and fret; mark bends, slides, hammer-ons, and pull-offs. Nearby notes show their beat/bar position and estimated rhythmic duration, and support arrow-key navigation, Home/End, and Enter to edit. Tab edits and practice settings are saved per track in this browser.
- Browse chord-library voicings with finger numbers and select a shape for the studio.

## Project layout

- `backend/` — FastAPI API, audio ingest, Demucs separation, analysis, transcription, cache, and tests.
- `frontend/` — Next.js App Router studio and browser audio playback.
- `backend/evaluation/` — deterministic synthetic benchmark, local audio evaluators, cached-song weak-label reports, and optional arrangement-review schema/prompt.

## Requirements

- Docker Desktop for the full Docker setup, or Python 3.11+, Node.js/npm, and FFmpeg for local setup.
- Model weights and Python packages for Demucs and Basic Pitch. These can take substantial disk space and processing time.
- Network access for YouTube search/download and for optional lyric lookup.

## Quick start with Docker

From the project root:

```sh
docker compose up --build
```

- Web studio: <http://localhost:3000>
- Backend API: <http://localhost:8000>
- Health check: <http://localhost:8000/health>

Docker Compose mounts `backend/app/storage` for cached tracks. The frontend container installs its npm packages when it starts.

## Local development

Start the backend in one terminal:

```sh
cd backend
python -m venv .venv
# Windows PowerShell: .venv\Scripts\Activate.ps1
# macOS/Linux:       source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

Start the frontend in another terminal:

```sh
cd frontend
npm install
npm run dev
```

Open <http://localhost:3000>. The `/studio/demo` route includes a browser-synthesized demo and does not require an analyzed song.

## Configuration

Backend settings use the `CHORD_XRAY_` environment prefix. Common options:

| Variable | Purpose | Default |
| --- | --- | --- |
| `CHORD_XRAY_STORAGE_DIR` | Local storage root | `backend/app/storage` |
| `CHORD_XRAY_CACHE_DIR` | Analysis and stem cache | `backend/app/storage/cache` |
| `CHORD_XRAY_DEMUCS_MODEL` | Separation model (`htdemucs`, `htdemucs_ft`, or `htdemucs_6s`) | `htdemucs` |
| `CHORD_XRAY_SEPARATOR_BACKEND` | Registered separation adapter | `demucs` |
| `CHORD_XRAY_BEAT_TRACKER` | Beat backend (`beat_this` or fallback `librosa`) | `beat_this` |
| `CHORD_XRAY_BEAT_THIS_CHECKPOINT` | Beat This! checkpoint name or local file | `final0` |
| `CHORD_XRAY_BEAT_THIS_DBN` | Request optional DBN postprocessing (requires a compatible madmom install) | `false` |
| `CHORD_XRAY_NEURAL_CHORD_MODEL` | ONNX chord model path; CREMA model is downloaded there on first use when missing | `backend/app/storage/models/crema_chords.onnx` |
| `CHORD_XRAY_NEURAL_CHORD_LABELS` | Optional JSON labels for a custom chroma-input ONNX model; leave unset for CREMA | unset |
| `CHORD_XRAY_NEURAL_CHORD_WEIGHT` | ONNX posterior weight from 0 to 1; 1 makes CREMA the primary chord scorer | `1.0` |
| `CHORD_XRAY_VERIFY_CHORDS` | Add chroma residual and low-confidence flags | `true` |
| `CHORD_XRAY_CHORD_RESIDUAL_THRESHOLD` | Residual above which a chord slot is flagged | `0.62` |
| `CHORD_XRAY_CONFIDENCE_CALIBRATION` | Optional isotonic calibration JSON path | unset |
| `CHORD_XRAY_GUITAR_TUNING` | Guitar tuning override (`auto`, `standard`, `half_step_down`, `drop_d`, `dadgad`) | `auto` |
| `CHORD_XRAY_BASS_STRINGS` | Bass strings (`0` auto, `4`, or `5`) | `0` |
| `CHORD_XRAY_FRETBOARD_POSITION` | Optional first fret of a five-fret hand window | unset |
| `CHORD_XRAY_SAMPLE_RATE` | Analysis/output sample rate | `44100` |
| `CHORD_XRAY_MAX_UPLOAD_MB` | Maximum upload size | `100` |
| `CHORD_XRAY_DEVICE` | Demucs device (`auto`, `cuda`, `mps`, or `cpu`) | `auto` |
| `CHORD_XRAY_QUEUE_CONCURRENCY` | Local analysis worker count (1–4) | `1` |
| `CHORD_XRAY_CACHE_MAX_GB` | Maximum completed-track cache size | `10` |
| `CHORD_XRAY_CACHE_MAX_AGE_DAYS` | Maximum completed-track cache age | `90` |
| `CHORD_XRAY_PREFETCH_MODEL_ON_START` | Download missing Demucs model weights at startup | `true` |
| `CHORD_XRAY_CHORD_VOCABULARY` | Default vocabulary (`basic`, `standard`, `full`) | `standard` |
| `CHORD_XRAY_CORS_ORIGINS` | Comma-separated allowed frontend origins | `http://localhost:3000,http://127.0.0.1:3000` |
| `CHORD_XRAY_ARRANGEMENT_REVIEW_URL` | Optional review adapter endpoint | unset |
| `CHORD_XRAY_ARRANGEMENT_REVIEW_TOKEN` | Optional bearer token for that adapter | unset |

The frontend uses `NEXT_PUBLIC_API_URL` to find the backend when needed. The Spotify search route accepts `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, and optional `SPOTIFY_MARKET`; the main song search workflow uses the backend YouTube search. Docker Compose sets the frontend API address to `http://localhost:8000` for browser access.

### Phase 2 accuracy options

Beat This! is the default beat and downbeat tracker. Its `final0` checkpoint downloads on first use. If Beat This!, its checkpoint, or inference is unavailable, the analyzer logs the reason and falls back to librosa. Set `CHORD_XRAY_BEAT_TRACKER=librosa` to explicitly use the fallback. DBN postprocessing is off by default. [Beat This! inference API](https://github.com/CPJKU/beat_this).

CREMA ONNX is the default chord recognizer. On first analysis, Chord X-Ray downloads its 2.7 MB model from a pinned Hugging Face revision into the model cache, verifies SHA-256, then atomically installs it. The decoder combines CREMA probabilities from the full mix and separated accompaniment stem, then applies key-aware Viterbi smoothing. If the full mix is unavailable, it uses the accompaniment stem alone. When the selected chord vocabulary cannot represent CREMA classes, fusion discounts those unsupported classes and lowers model influence for ambiguous slots. If ONNX Runtime, model download, or inference is unavailable, the analyzer logs the reason and falls back to the chroma/Viterbi chord recognizer. Set `CHORD_XRAY_NEURAL_CHORD_WEIGHT` below `1.0` to blend the CREMA probabilities with chroma scores, or set `CHORD_XRAY_NEURAL_CHORD_LABELS` to use a custom chroma-input ONNX model. The CREMA model is BSD-2-Clause; attribution and license details are in the model card. [CREMA ONNX model](https://huggingface.co/thebluescreen/crema-chords-onnx), [ONNX Runtime](https://onnxruntime.ai/).

Chord verification compares each chosen slot with the matching bar's observed chroma. It adds `verification_residual` and `low_confidence`, preserves the selected chord, and retains up to three alternatives. Existing `confidence` remains the raw value; `raw_confidence` makes that explicit. `calibrated_confidence` is only populated when a calibration file is configured. To fit one from labeled samples, provide JSON such as `{"samples":[{"raw_confidence":0.7,"correct":true},{"raw_confidence":0.4,"correct":false}]}` and run `python -m evaluation.calibrate_confidence samples.json --output calibration.json`. Calibration is only as representative as its labeled examples; no calibration curve is bundled because no independent labeled real-song set is currently available.

The studio can remap notes to standard, half-step-down, Drop D, or DADGAD tuning and constrain guitar fingering to a five-fret position. Auto tuning suggestions are heuristic and should be checked against the recording. Bass detection supports four or five strings; an explicit `CHORD_XRAY_BASS_STRINGS` value overrides auto detection. `htdemucs_ft` and `htdemucs_6s` can be selected with `CHORD_XRAY_DEMUCS_MODEL`; the six-stem model adds guitar, piano, and other tracks to the mixer. If an optional model fails, separation falls back to `htdemucs`. The piano stem may be weak on some material, so listen before relying on it.

## API

All API paths are served by FastAPI at the backend origin.

| Method and path | Purpose |
| --- | --- |
| `GET /health` | Backend status check |
| `GET /health/details` | FFmpeg, yt-dlp, Demucs/model, Basic Pitch, compute device, disk, and optional Phase 2 setup checks |
| `GET /api/setup/prefetch` | Read separation-model setup status |
| `POST /api/setup/prefetch` | Start downloading/loading Demucs weights in the background |
| `GET /api/search/youtube?q=...` | Search YouTube recordings |
| `POST /api/ingest/upload` | Upload audio as multipart form field `file` |
| `POST /api/ingest/youtube` | Submit JSON `{ "url": "..." }` for a YouTube URL |
| `GET /api/jobs/{job_id}` | Poll queued/running/completed/failed job status |
| `GET /api/jobs/{job_id}/events` | Stream status changes with server-sent events |
| `GET /api/jobs/{job_id}/preview` | Read chords and stems once ready, while note transcription continues |
| `POST /api/jobs/{job_id}/cancel` | Cancel a queued job or request cancellation at a safe stage boundary |
| `POST /api/tracks/{track_id}/reanalyze` | Reanalyze a cached track; optional vocabulary query |
| `POST /api/tracks/{track_id}/beat-grid` | Rebuild a cached analysis from corrected `beats`, `meter`, and `beat_one_index` JSON without repeating stem separation |
| `GET /api/tracks` | List cached track metadata |
| `GET /api/tracks/{track_id}/analysis` | Get the `TrackAnalysis` response, including chords, notes, stems, and arrangement |
| `GET /api/tracks/{track_id}/stems/{stem_filename}` | Stream a stem with byte-range support |
| `GET /api/storage` | List cached tracks and their storage use |
| `POST /api/storage/cleanup` | Apply configured age and total-size cache limits |
| `DELETE /api/storage/tracks/{track_id}` | Delete one completed track cache |

The API contract keeps the analysis in the `TrackAnalysis` response. Structured sections, loop fit, capo, strumming, and bar timing are fields inside its existing `arrangement` object. Analysis files are written to a temporary file and atomically replaced after successful processing; failed reanalysis or beat-grid correction leaves the prior completed result available.

The job broker uses a local SQLite database in the storage directory, so no separate queue service is needed. `GET /api/jobs/{job_id}` remains available as a polling fallback to the event stream. ETA values are rough estimates derived from current job progress. Cancellation during a model or analysis stage takes effect when that stage reaches a safe stopping point.

The setup page at `/setup` checks installed tools and model availability and offers on-demand model prefetch. The storage page at `/settings/storage` lists cached tracks and offers cleanup or per-track deletion. Completed-track cache eviction runs after successful analyses and respects the configured age and total-size limits; currently running tracks are protected. The `/studio/demo` session is synthesized in the browser and works without downloaded model weights.

## Analysis notes and limits

- Demucs' standard four-stem model groups guitar with other accompaniment. `htdemucs_6s` can provide isolated guitar, piano, and other stems; the six-stem mixer exposes all of them.
- Beat, meter, downbeat, section, and chord estimates can be ambiguous, especially for short intros, unusual meters, sparse audio, or recordings with prominent vocals/melody. The progression is a practice suggestion, not a verified transcription.
- The detailed chord timeline preserves the decoded analysis. The progression view summarizes that evidence into bar/half-bar slots and repeat candidates.
- Strum directions are inferred suggestions based on onset timing and the alternating down/up convention. `x` indicates a percussive transient with weak chroma; the source audio does not prove the player's actual picking direction or muting technique.
- Reference pitch does not establish a guitar's string tuning. Detected tuning and bass string count are suggestions; use the studio selectors to correct the tuning and re-map frets.
- Raw chord confidence combines template similarity and candidate margin. A configured isotonic curve adds calibrated confidence separately. Without a calibration file, confidence is uncalibrated; repeat fit measures agreement among selected bar slots, not a probability.
- Browser storage is local to the browser profile and device. Clearing browser data removes practice edits and preferences.
- Lyrics depend on a matching external lyric result and may be absent or imperfect.
- Stem separation, transcription, and MIDI inference vary by recording and hardware. The synthetic benchmark does not measure real-world separation quality, browser playback, or exact physical fingering.

## Optional arrangement review

Set `CHORD_XRAY_ARRANGEMENT_REVIEW_URL` to a trusted provider adapter and optionally set `CHORD_XRAY_ARRANGEMENT_REVIEW_TOKEN`. The adapter receives one JSON `POST` containing `prompt`, `schema`, and cleaned `analysis` data; it does not receive audio. Its response must match `backend/evaluation/review-schema.json`. Local validation rejects unsupported changes to the chord sequence, section order, key, strum timing, or loop length. If the provider is missing, times out, returns invalid data, or proposes unsupported edits, the deterministic arrangement is kept.

## Tests and evaluation

Run from `backend`:

```sh
python -m pytest -q
python -m evaluation.benchmark
```

To save a benchmark report:

```sh
python -m evaluation.benchmark --report evaluation/results.json
```

The benchmark creates 12 deterministic songs with known chords, tempos, note onsets, and pitches. It reports duration-weighted chord-root and root-plus-quality accuracy, loop match, and note pitch/onset F1. It is a repeatable synthetic check, not a guarantee of accuracy on arbitrary recordings.

### Labeled audio manifest for future real-data evaluation

The full evaluation uses audio that you supply locally; the project does not download or include annotated commercial recordings. Create a `manifest.json` beside your audio files using this normalized format:

```json
{
  "songs": [
    {
      "id": "my-recording-01",
      "audio": "audio/my-recording-01.wav",
      "meter": 4,
      "beats": [0.12, 0.62, 1.12, 1.62],
      "downbeats": [0.12, 2.12],
      "chords": [
        {"start": 0.12, "end": 2.12, "symbol": "Am"},
        {"start": 2.12, "end": 4.12, "symbol": "F"}
      ],
      "notes": [{"time": 0.15, "midi": 57}]
    }
  ]
}
```

Audio paths are relative to the manifest. Supported labels are beats and downbeats in seconds, meter `3` or `4`, chord intervals and symbols, and optional note onset/pitch values. `backend/evaluation/dataset.py` validates and loads this format, and `backend/evaluation/full_benchmark.py` runs the labeled audio through normalization, stem separation, and analysis. Dataset-specific import adapters for public sets such as Isophonics or JAAH are not included. Keep audio and labels local and do not commit recordings unless you have permission to share them.

`backend/evaluation/BASELINE.md` records the current synthetic baseline and which real-data accuracy measurements remain pending. The synthetic benchmark acts as quick mode and reports beat/downbeat F-measure, meter accuracy, and per-stage runtime. The full-data runner evaluates locally supplied audio and available labels. Runtime varies with hardware and should be compared on the same machine.

Run the full local audio evaluator with a labeled manifest:

```sh
python -m evaluation.full_benchmark path/to/manifest.json --report path/to/report.json
```

For audio-only smoke checks when no labels are available, pass `--smoke-only`. This mode reports the estimated tempo, meter, key, capo, progression, and processing time; it does not calculate accuracy. Full mode reports only metrics for labels present in each song's manifest entry. It runs local normalization and Demucs separation and can take several minutes per song. The repository ignores `local-*.json` manifests and `real-*.json` reports so local paths and evaluation data are not accidentally shared.

For the nine songs already in the local cache, `python -m evaluation.reanalyze_cached_songs` analyzes cached stems in memory and writes `results-after.json` without changing cached analyses. `results-before.json` is the saved cache snapshot. `real-song-weak-labels.json` contains four user-verified chart labels and five unlabeled songs; `python -m evaluation.score_weak_labels` reports chord-root precision/recall and key categories (`exact`, `relative`, `parallel`, `semitone_off`, `other`). These chart labels are weak references, so the resulting scores are not general real-world accuracy estimates.
