import { LoopRegion, MixerMap, StemKey, StemUrls } from "@/types/analysis";
import { SyncClock } from "./SyncClock";
import { isMetronomeDownbeat, secondsPerBeat, shouldResyncStem, shouldScheduleMetronomeClick } from "./audioTiming";

interface StemChannel {
  key: StemKey;
  audio: HTMLAudioElement;
  source: MediaElementAudioSourceNode;
  gain: GainNode;
  analyser: AnalyserNode;
  pitch?: AudioWorkletNode;
  meterBuffer: Uint8Array<ArrayBuffer>;
}

const STEM_KEYS: StemKey[] = ["vocals", "guitar", "bass", "drums", "other", "piano"];

/**
 * Multi-stem Web Audio engine with pitch-preserving slowdown (0.5x - 1.0x),
 * solo/mute/gain routing, per-stem RMS metering, and SyncClock locking.
 */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private channels: Partial<Record<StemKey, StemChannel>> = {};
  private clock = new SyncClock();
  private metronomeTimer: number | null = null;
  private metronomeGeneration = 0;
  private metronomeBpm = 120;
  private metronomeMeter = 4;
  private nextMetronomeTime = 0;
  private metronomeBeat = 0;
  private metronomeOscillators = new Set<OscillatorNode>();
  private mixer: MixerMap = {
    vocals: { gain: 1.0, muted: false, solo: false },
    guitar: { gain: 1.0, muted: false, solo: false },
    bass: { gain: 1.0, muted: false, solo: false },
    drums: { gain: 1.0, muted: false, solo: false },
    other: { gain: 1.0, muted: false, solo: false },
    piano: { gain: 1.0, muted: false, solo: false },
  };
  private isLoaded = false;

  getClock(): SyncClock {
    return this.clock;
  }

  async loadStems(
    stemUrls: StemUrls,
    durationSec: number,
    apiBaseUrl = ""
  ): Promise<void> {
    this.dispose();

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 1.0;
    this.masterGain.connect(this.ctx.destination);

    this.clock.attachContext(this.ctx);
    this.clock.setDuration(durationSec);

    const pitchAvailable = await this.ctx.audioWorklet?.addModule("/pitch-shift.js")
      .then(() => true, () => false);
    await Promise.all(
      STEM_KEYS.filter((key) => !!stemUrls[key]).map(async (key) => {
        const rawUrl = stemUrls[key];
        if (!rawUrl) return;
        const resolvedUrl =
          rawUrl.startsWith("http") || rawUrl.startsWith("blob:") || rawUrl.startsWith("/demos/")
            ? rawUrl
            : `${apiBaseUrl}${rawUrl}`;

        const audio = new Audio();
        audio.crossOrigin = "anonymous";
        audio.preload = "auto";
        audio.src = resolvedUrl;
        audio.preservesPitch = true;
        (audio as unknown as { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;

        await new Promise<void>((resolve, reject) => {
          if (audio.readyState >= 2) {
            resolve();
            return;
          }
          const onReady = () => {
            cleanup();
            resolve();
          };
          const onErr = () => {
            cleanup();
            reject(new Error(`Failed to load ${key} stem from ${resolvedUrl}`));
          };
          const cleanup = () => {
            audio.removeEventListener("canplaythrough", onReady);
            audio.removeEventListener("loadeddata", onReady);
            audio.removeEventListener("error", onErr);
          };
          audio.addEventListener("canplaythrough", onReady);
          audio.addEventListener("loadeddata", onReady);
          audio.addEventListener("error", onErr);
          audio.load();
        });

        if (!this.ctx || !this.masterGain) return;
        const source = this.ctx.createMediaElementSource(audio);
        const gain = this.ctx.createGain();
        const analyser = this.ctx.createAnalyser();
        analyser.fftSize = 256;

        const pitch = pitchAvailable ? new AudioWorkletNode(this.ctx, "chord-xray-pitch", {
          outputChannelCount: [2],
        }) : undefined;
        if (pitch) source.connect(pitch).connect(gain);
        else source.connect(gain);
        gain.connect(analyser);
        analyser.connect(this.masterGain);

        this.channels[key] = {
          key,
          audio,
          source,
          gain,
          analyser,
          pitch,
          meterBuffer: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
        };
      })
    );

    this.applyMixer();
    this.isLoaded = true;
  }

  async play(): Promise<void> {
    if (!this.isLoaded || !this.ctx) return;
    if (this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
    const targetTime = this.clock.getTrackTime();
    const rate = this.clock.getPlaybackRate();

    await Promise.all(
      STEM_KEYS.map(async (key) => {
        const ch = this.channels[key];
        if (!ch) return;
        ch.audio.playbackRate = rate;
        if (Math.abs(ch.audio.currentTime - targetTime) > 0.03) {
          ch.audio.currentTime = targetTime;
        }
        await ch.audio.play();
      })
    ).catch((error) => {
      this.pause();
      throw error;
    });

    this.clock.play(targetTime);
  }

  pause(): void {
    this.clock.pause();
    for (const key of STEM_KEYS) {
      this.channels[key]?.audio.pause();
    }
  }

  seek(timeSec: number): void {
    this.clock.seek(timeSec);
    const clamped = this.clock.getTrackTime();
    for (const key of STEM_KEYS) {
      const ch = this.channels[key];
      if (ch) {
        ch.pitch?.port.postMessage(null);
        ch.audio.currentTime = clamped;
      }
    }
  }

  setPlaybackRate(rate: number): void {
    this.clock.setPlaybackRate(rate);
    const clamped = this.clock.getPlaybackRate();
    for (const key of STEM_KEYS) {
      const ch = this.channels[key];
      if (ch) {
        ch.audio.playbackRate = clamped;
      }
    }
  }

  setTranspose(semitones: number): boolean {
    const channels = Object.values(this.channels);
    if (!this.ctx || (semitones && !channels.every((channel) => channel.pitch))) return false;
    for (const channel of channels) {
      channel.pitch?.parameters.get("semitones")?.setValueAtTime(semitones, this.ctx.currentTime);
    }
    return true;
  }

  async countIn(bpm: number, rate: number, signal: AbortSignal): Promise<boolean> {
    const context = this.ctx;
    const master = this.masterGain;
    if (!context || !master || signal.aborted) return false;
    await context.resume();
    if (signal.aborted) return false;
    const interval = secondsPerBeat(bpm * rate);
    const start = context.currentTime + 0.02;
    return new Promise((resolve) => {
      const clicks = Array.from({ length: 4 }, (_, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const time = start + index * interval;
        oscillator.frequency.value = index === 0 ? 1100 : 820;
        gain.gain.setValueAtTime(0.18, time);
        gain.gain.exponentialRampToValueAtTime(0.001, time + 0.08);
        oscillator.connect(gain).connect(master);
        oscillator.start(time);
        oscillator.stop(time + 0.085);
        oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
        return oscillator;
      });
      const timer = window.setTimeout(() => {
        signal.removeEventListener("abort", cancel);
        resolve(true);
      }, (interval * 4 + 0.02) * 1000);
      function cancel() {
        window.clearTimeout(timer);
        clicks.forEach((click) => click.disconnect());
        resolve(false);
      }
      signal.addEventListener("abort", cancel, { once: true });
    });
  }

  async startMetronome(bpm: number, meter: number): Promise<boolean> {
    this.setMetronomeTempo(bpm, meter);
    const context = this.ctx;
    const master = this.masterGain;
    if (!context || !master) return false;
    if (this.metronomeTimer !== null) return true;

    const generation = ++this.metronomeGeneration;
    await context.resume();
    if (generation !== this.metronomeGeneration || this.ctx !== context || this.masterGain !== master) return false;
    this.nextMetronomeTime = context.currentTime + 0.04;
    this.metronomeBeat = 0;
    this.metronomeTimer = window.setInterval(() => this.scheduleMetronomeClicks(), 25);
    this.scheduleMetronomeClicks();
    return true;
  }

  setMetronomeTempo(bpm: number, meter: number): void {
    this.metronomeBpm = Math.max(30, Math.min(300, Number.isFinite(bpm) ? bpm : 120));
    this.metronomeMeter = meter === 3 ? 3 : 4;
  }

  stopMetronome(): void {
    this.metronomeGeneration++;
    if (this.metronomeTimer !== null) window.clearInterval(this.metronomeTimer);
    this.metronomeTimer = null;
    this.metronomeBeat = 0;
    for (const oscillator of this.metronomeOscillators) {
      try { oscillator.stop(); } catch { /* The click already ended. */ }
    }
    this.metronomeOscillators.clear();
  }

  private scheduleMetronomeClicks(): void {
    const context = this.ctx;
    const master = this.masterGain;
    if (!context || !master || context.state === "closed") return;
    while (shouldScheduleMetronomeClick(this.nextMetronomeTime, context.currentTime)) {
      const accent = isMetronomeDownbeat(this.metronomeBeat);
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const clickTime = this.nextMetronomeTime;
      oscillator.type = "sine";
      oscillator.frequency.value = accent ? 1320 : 880;
      gain.gain.setValueAtTime(accent ? 0.2 : 0.12, clickTime);
      gain.gain.exponentialRampToValueAtTime(0.001, clickTime + 0.045);
      oscillator.connect(gain).connect(master);
      oscillator.start(clickTime);
      oscillator.stop(clickTime + 0.05);
      this.metronomeOscillators.add(oscillator);
      oscillator.onended = () => {
        this.metronomeOscillators.delete(oscillator);
        oscillator.disconnect(); gain.disconnect();
      };
      this.nextMetronomeTime += secondsPerBeat(this.metronomeBpm);
      this.metronomeBeat = (this.metronomeBeat + 1) % this.metronomeMeter;
    }
  }

  setLoop(loop: LoopRegion): void {
    this.clock.setLoop(loop);
  }

  updateMixer(nextMixer: MixerMap): void {
    this.mixer = nextMixer;
    this.applyMixer();
  }

  private applyMixer(): void {
    const anySolo = STEM_KEYS.some((k) => this.mixer[k].solo);
    for (const key of STEM_KEYS) {
      const ch = this.channels[key];
      if (!ch || !this.ctx) continue;
      const state = this.mixer[key];
      const active = anySolo ? state.solo && !state.muted : !state.muted;
      const targetGain = active ? state.gain : 0.0;
      ch.gain.gain.setTargetAtTime(targetGain, this.ctx.currentTime, 0.015);
    }
  }

  /**
   * Called inside the 60fps animation frame to handle A-B loop wraparound
   * and keep all 4 stems tightly locked within 30ms.
   */
  syncFrame(): { timeSec: number; looped: boolean; ended: boolean } {
    const { timeSec, looped, ended } = this.clock.tick();

    if (looped) {
      for (const key of STEM_KEYS) {
        const ch = this.channels[key];
        if (ch) {
          ch.pitch?.port.postMessage(null);
          ch.audio.currentTime = timeSec;
        }
      }
    } else if (ended) {
      for (const key of STEM_KEYS) {
        this.channels[key]?.audio.pause();
      }
    } else if (this.clock.getIsPlaying()) {
      // Gentle drift guard against master clock
      for (const key of STEM_KEYS) {
        const ch = this.channels[key];
        if (ch && !ch.audio.paused && shouldResyncStem(ch.audio.currentTime, timeSec)) {
          ch.audio.currentTime = timeSec;
        }
      }
    }

    return { timeSec, looped, ended };
  }

  /** Returns normalized 0..1 RMS level for each stem for VU meters. */
  getMeterLevels(): Record<StemKey, number> {
    const levels: Record<StemKey, number> = {
      vocals: 0,
      guitar: 0,
      bass: 0,
      drums: 0,
      other: 0,
      piano: 0,
    };

    for (const key of STEM_KEYS) {
      const ch = this.channels[key];
      if (!ch) continue;
      ch.analyser.getByteTimeDomainData(ch.meterBuffer);
      let sumSq = 0;
      for (let i = 0; i < ch.meterBuffer.length; i++) {
        const v = (ch.meterBuffer[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / ch.meterBuffer.length);
      levels[key] = Math.min(1, rms);
    }
    return levels;
  }

  dispose(): void {
    this.stopMetronome();
    this.pause();
    for (const key of STEM_KEYS) {
      const ch = this.channels[key];
      if (ch) {
        ch.audio.src = "";
        try {
          ch.source.disconnect();
          ch.pitch?.disconnect();
          ch.gain.disconnect();
          ch.analyser.disconnect();
        } catch {
          // Ignore disconnect errors on teardown
        }
      }
    }
    this.channels = {};
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.masterGain = null;
    this.isLoaded = false;
  }
}
