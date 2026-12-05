const SIZE = 2048;
const HOP = SIZE / 4;
const HALF = SIZE / 2;
const TAU = 2 * Math.PI;

class PitchShift extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: "semitones", defaultValue: 0, automationRate: "k-rate" }];
  }

  constructor() {
    super();
    this.index = 0;
    this.channels = [];
    this.ratio = 1;
    this.window = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(TAU * i / SIZE));
    this.reverse = Uint16Array.from({ length: SIZE }, (_, i) => {
      let result = 0;
      for (let bit = SIZE; bit > 1; bit >>= 1, i >>= 1) result = (result << 1) | (i & 1);
      return result;
    });
    this.cos = Float64Array.from({ length: HALF }, (_, i) => Math.cos(TAU * i / SIZE));
    this.sin = Float64Array.from({ length: HALF }, (_, i) => Math.sin(TAU * i / SIZE));
    this.port.onmessage = () => {
      this.channels = [];
      this.index = 0;
    };
  }

  fft(real, imag, inverse) {
    for (let i = 0; i < SIZE; i++) {
      const j = this.reverse[i];
      if (j <= i) continue;
      const r = real[j];
      const q = imag[j];
      real[j] = real[i];
      imag[j] = imag[i];
      real[i] = r;
      imag[i] = q;
    }

    for (let span = 2; span <= SIZE; span *= 2) {
      const halfSpan = span / 2;
      const stride = SIZE / span;
      for (let start = 0; start < SIZE; start += span) {
        for (let k = 0; k < halfSpan; k++) {
          const a = start + k;
          const b = a + halfSpan;
          const cosine = this.cos[k * stride];
          const sine = this.sin[k * stride] * (inverse ? 1 : -1);
          const r = real[b] * cosine - imag[b] * sine;
          const q = real[b] * sine + imag[b] * cosine;
          real[b] = real[a] - r;
          imag[b] = imag[a] - q;
          real[a] += r;
          imag[a] += q;
        }
      }
    }
  }

  createChannel() {
    return {
      input: new Float64Array(SIZE),
      output: new Float64Array(SIZE),
      real: new Float64Array(SIZE),
      imag: new Float64Array(SIZE),
      prior: new Float64Array(HALF),
      phase: new Float64Array(HALF),
      magnitudes: new Float64Array(HALF),
      frequencies: new Float64Array(HALF),
      firstFrame: true,
    };
  }

  render(channel, cursor) {
    const { input, output, real, imag, prior, phase, magnitudes, frequencies } = channel;
    for (let i = 0; i < SIZE; i++) {
      real[i] = input[(cursor + i) % SIZE] * this.window[i];
    }
    imag.fill(0);
    this.fft(real, imag, false);
    magnitudes.fill(0);
    frequencies.fill(0);

    const advance = TAU * HOP / SIZE;
    for (let bin = 0; bin < HALF; bin++) {
      const angle = Math.atan2(imag[bin], real[bin]);
      const magnitude = Math.hypot(real[bin], imag[bin]);
      const delta = angle - prior[bin] - bin * advance;
      const residual = delta - TAU * Math.round(delta / TAU);
      prior[bin] = angle;
      const target = Math.round(bin * this.ratio);
      if (target >= HALF) continue;
      const trueBin = channel.firstFrame ? bin : bin + residual / advance;
      if (channel.firstFrame) phase[target] = angle;
      magnitudes[target] += magnitude;
      frequencies[target] += magnitude * trueBin * this.ratio;
    }
    real.fill(0);
    imag.fill(0);
    for (let bin = 0; bin < HALF; bin++) {
      const magnitude = magnitudes[bin];
      if (magnitude === 0) continue;
      if (!channel.firstFrame) {
        const angle = phase[bin] + advance * frequencies[bin] / magnitude;
        phase[bin] = angle - TAU * Math.round(angle / TAU);
      }
      real[bin] = magnitude * Math.cos(phase[bin]);
      if (bin === 0) continue;
      imag[bin] = magnitude * Math.sin(phase[bin]);
      real[SIZE - bin] = real[bin];
      imag[SIZE - bin] = -imag[bin];
    }
    channel.firstFrame = false;
    this.fft(real, imag, true);
    for (let i = 0; i < SIZE; i++) {
      output[(cursor + i) % SIZE] += real[i] * this.window[i] / (SIZE * 1.5);
    }
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output?.length) return true;
    const ratio = 2 ** (parameters.semitones[0] / 12);
    if (ratio !== this.ratio) {
      this.ratio = ratio;
      this.channels = [];
      this.index = 0;
    }
    if (ratio === 1) {
      for (let channel = 0; channel < output.length; channel++) {
        const signal = input[channel] ?? input[0];
        if (signal) output[channel].set(signal);
      }
      return true;
    }
    while (this.channels.length < output.length) this.channels.push(this.createChannel());

    for (let frame = 0; frame < output[0].length; frame++) {
      const cursor = this.index % SIZE;
      for (let i = 0; i < output.length; i++) {
        const signal = input[i] ?? input[0];
        const channel = this.channels[i];
        output[i][frame] = channel.output[cursor];
        channel.output[cursor] = 0;
        channel.input[cursor] = signal?.[frame] ?? 0;
        if ((this.index + 1) % HOP === 0) this.render(channel, (cursor + 1) % SIZE);
      }
      this.index++;
    }
    return true;
  }
}

registerProcessor("chord-xray-pitch", PitchShift);
