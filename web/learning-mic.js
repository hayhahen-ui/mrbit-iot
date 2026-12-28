'use strict';

// Capture at the device's rate and send mono 16 kHz PCM to the gateway.
// Average each output sample's input interval, including across worklet blocks.
const outputRate = 16000;

class LearningMic extends AudioWorkletProcessor {
  remaining = sampleRate;
  sum = 0;

  process(inputs) {
    const samples = inputs[0]?.[0];
    if (!samples?.length) return true;
    const pcm = new Int16Array(Math.ceil(samples.length * outputRate / sampleRate));
    let length = 0;
    for (const value of samples) {
      let ticks = outputRate;
      while (ticks > 0) {
        const used = Math.min(ticks, this.remaining);
        this.sum += value * used;
        this.remaining -= used;
        ticks -= used;
        if (this.remaining === 0) {
          const sample = this.sum * 32768 / sampleRate;
          pcm[length++] = Math.max(-32768, Math.min(32767, sample));
          this.remaining = sampleRate;
          this.sum = 0;
        }
      }
    }
    if (length) this.port.postMessage(pcm.subarray(0, length), [pcm.buffer]);
    // Leave the connected output silent. The mic is never played to the speakers.
    return true;
  }
}

registerProcessor('learning-mic', LearningMic);
