'use strict';

// The AudioContext supplies mono 16 kHz samples. Never route mic audio to speakers.
class LearningMic extends AudioWorkletProcessor {
  process(inputs) {
    const samples = inputs[0][0];
    if (samples) {
      const pcm = Int16Array.from(samples, value => Math.max(-32768, Math.min(32767, value * 32768)));
      this.port.postMessage(pcm, [pcm.buffer]);
    }
    return true;
  }
}

registerProcessor('learning-mic', LearningMic);
