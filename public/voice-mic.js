/* global AudioWorkletProcessor, sampleRate, registerProcessor */
class VoiceMic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.filled = 0;
    this.sum = 0;
    this.samples = new ArrayBuffer(3200);
    this.view = new DataView(this.samples);
    this.count = 0;
    this.squares = 0;
  }
  process(inputs) {
    const channels = inputs[0];
    if (!channels?.length) return true;
    for (let frame = 0; frame < channels[0].length; frame++) {
      let mono = 0;
      for (const channel of channels) mono += channel[frame] / channels.length;
      let remaining = 1;
      while (remaining > 1e-8) {
        const weight = Math.min(remaining, this.ratio - this.filled);
        this.sum += mono * weight;
        this.filled += weight;
        remaining -= weight;
        if (this.filled >= this.ratio - 1e-8) {
          const sample = Math.max(-1, Math.min(1, this.sum / this.ratio));
          this.view.setInt16(this.count * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
          this.squares += sample * sample;
          this.count++;
          this.filled = this.sum = 0;
          if (this.count === 1600) {
            this.port.postMessage({ pcm: this.samples, level: Math.min(1, Math.sqrt(this.squares / 1600) * 5) }, [this.samples]);
            this.samples = new ArrayBuffer(3200);
            this.view = new DataView(this.samples);
            this.count = this.squares = 0;
          }
        }
      }
    }
    return true;
  }
}
registerProcessor('voice-mic', VoiceMic);
