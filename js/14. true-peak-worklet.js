const TRUE_PEAK_WORKLET_PROTOCOL_VERSION = 1;

class MusicPlayerTruePeakProcessor extends AudioWorkletProcessor {
  constructor(options = {}) {
    super();
    const processorOptions = options?.processorOptions || {};
    if (Number(processorOptions.protocolVersion) !== TRUE_PEAK_WORKLET_PROTOCOL_VERSION) {
      throw new Error("True Peak Worklet protocol version mismatch");
    }
    this.lookaheadFrames = 128;
    this.delay = [new Float32Array(this.lookaheadFrames), new Float32Array(this.lookaheadFrames)];
    this.enabled = processorOptions.enabled !== false;
    this.ceiling = Math.max(0.501, Math.min(0.988, Number(processorOptions.ceiling) || 0.891));
    this.gain = 1;
    this.processCount = 0;
    this.port.onmessage = event => {
      if (event.data?.type !== "settings") return;
      this.enabled = event.data.enabled === true;
      const ceiling = Number(event.data.ceiling);
      if (Number.isFinite(ceiling)) this.ceiling = Math.max(0.501, Math.min(0.988, ceiling));
    };
  }

  process(inputs, outputs) {
    const input = inputs[0] || [];
    const output = outputs[0] || [];
    const frameCount = output[0]?.length || 0;
    if (!frameCount) return true;

    if (!this.enabled) {
      for (let channel = 0; channel < output.length; channel++) {
        const source = input[Math.min(channel, Math.max(0, input.length - 1))];
        if (source) output[channel].set(source.subarray(0, frameCount));
        else output[channel].fill(0);
        this.delay[Math.min(channel, 1)].fill(0);
      }
      this.gain = 1;
      return true;
    }

    let estimatedPeak = 0;
    for (let channel = 0; channel < output.length; channel++) {
      const source = input[Math.min(channel, Math.max(0, input.length - 1))] || null;
      const delay = this.delay[Math.min(channel, 1)];
      const sampleAt = index => index < this.lookaheadFrames
        ? delay[index]
        : (source?.[index - this.lookaheadFrames] || 0);
      for (let index = 0; index < this.lookaheadFrames + frameCount; index++) {
        const current = sampleAt(index);
        estimatedPeak = Math.max(estimatedPeak, Math.abs(current));
        if (index + 1 < this.lookaheadFrames + frameCount) {
          const next = sampleAt(index + 1);
          for (let step = 1; step < 4; step++) {
            estimatedPeak = Math.max(
              estimatedPeak,
              Math.abs(current + (next - current) * (step / 4))
            );
          }
        }
      }
    }

    const targetGain = estimatedPeak <= this.ceiling
      ? 1
      : this.ceiling / estimatedPeak;
    const attackStep = targetGain < this.gain
      ? (this.gain - targetGain) / frameCount
      : 0;
    const releasePerSample = 1 - Math.exp(-1 / (sampleRate * 0.08));
    for (let index = 0; index < frameCount; index++) {
      if (attackStep) this.gain = Math.max(targetGain, this.gain - attackStep);
      else this.gain += (targetGain - this.gain) * releasePerSample;
      for (let channel = 0; channel < output.length; channel++) {
        output[channel][index] = this.delay[Math.min(channel, 1)][index] * this.gain;
      }
    }
    for (let channel = 0; channel < output.length; channel++) {
      const source = input[Math.min(channel, Math.max(0, input.length - 1))] || null;
      const sourceFrames = source?.length || 0;
      for (let index = 0; index < this.lookaheadFrames; index++) {
        this.delay[channel][index] = source && sourceFrames >= this.lookaheadFrames
          ? source[sourceFrames - this.lookaheadFrames + index]
          : (source?.[Math.max(0, sourceFrames - this.lookaheadFrames) + index] || 0);
      }
    }

    if (++this.processCount % 8 === 0) {
      this.port.postMessage({ type: "meter", peak: estimatedPeak });
    }
    return true;
  }
}

registerProcessor("music-player-true-peak-limiter", MusicPlayerTruePeakProcessor);
