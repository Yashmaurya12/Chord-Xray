import { LoopRegion } from "@/types/analysis";

/**
 * Hardware-locked playback clock synchronized to AudioContext.currentTime.
 * Eliminates requestAnimationFrame delta drift across tempo changes and A-B loops.
 */
export class SyncClock {
  private ctx: AudioContext | null = null;
  private isPlaying = false;
  private playbackRate = 1.0;
  private anchorAudioTime = 0;
  private anchorTrackTime = 0;
  private durationSec = 0;
  private loop: LoopRegion = { enabled: false, startSec: null, endSec: null };

  attachContext(ctx: AudioContext): void {
    this.ctx = ctx;
    if (this.isPlaying) {
      this.anchorAudioTime = ctx.currentTime;
    }
  }

  setDuration(durationSec: number): void {
    this.durationSec = Math.max(0, durationSec);
  }

  setLoop(loop: LoopRegion): void {
    this.loop = loop;
  }

  getPlaybackRate(): number {
    return this.playbackRate;
  }

  setPlaybackRate(rate: number): void {
    const clamped = Math.max(0.5, Math.min(1.0, rate));
    const current = this.getTrackTime();
    this.playbackRate = clamped;
    this.anchorTrackTime = current;
    if (this.ctx) {
      this.anchorAudioTime = this.ctx.currentTime;
    }
  }

  play(fromSec?: number): void {
    if (typeof fromSec === "number") {
      this.anchorTrackTime = Math.max(0, Math.min(this.durationSec || Infinity, fromSec));
    }
    this.anchorAudioTime = this.ctx ? this.ctx.currentTime : performance.now() / 1000;
    this.isPlaying = true;
  }

  pause(): void {
    this.anchorTrackTime = this.getTrackTime();
    this.isPlaying = false;
  }

  seek(toSec: number): void {
    const clamped = Math.max(0, Math.min(this.durationSec || Infinity, toSec));
    this.anchorTrackTime = clamped;
    this.anchorAudioTime = this.ctx ? this.ctx.currentTime : performance.now() / 1000;
  }

  getIsPlaying(): boolean {
    return this.isPlaying;
  }

  /**
   * Returns exact current track time in seconds, handling A-B loop wraparound.
   * Returns { timeSec, looped, ended }.
   */
  tick(): { timeSec: number; looped: boolean; ended: boolean } {
    const raw = this.getTrackTime();

    if (
      this.isPlaying &&
      this.loop.enabled &&
      this.loop.startSec !== null &&
      this.loop.endSec !== null &&
      this.loop.endSec > this.loop.startSec &&
      raw >= this.loop.endSec
    ) {
      this.seek(this.loop.startSec);
      return { timeSec: this.loop.startSec, looped: true, ended: false };
    }

    if (this.isPlaying && this.durationSec > 0 && raw >= this.durationSec) {
      this.seek(this.durationSec);
      this.isPlaying = false;
      return { timeSec: this.durationSec, looped: false, ended: true };
    }

    return { timeSec: raw, looped: false, ended: false };
  }

  getTrackTime(): number {
    if (!this.isPlaying) {
      return this.anchorTrackTime;
    }
    const now = this.ctx ? this.ctx.currentTime : performance.now() / 1000;
    const elapsed = Math.max(0, now - this.anchorAudioTime);
    const t = this.anchorTrackTime + elapsed * this.playbackRate;
    return this.durationSec > 0 ? Math.min(this.durationSec, t) : t;
  }
}
