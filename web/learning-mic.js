'use strict';

// Captures mono samples at the AudioContext's actual sample rate; resampled to 16 kHz PCM16 before ASR upload. Never route mic audio to speakers.
class LearningMic extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs && inputs[0] && inputs[0][0];
    if (channel && channel.length) {
      const pcm = new Int16Array(channel.length);
      for (let i = 0; i < channel.length; i++) {
        const value = channel[i];
        if (!Number.isFinite(value)) {
          pcm[i] = 0;
        } else {
          const clamped = Math.max(-1, Math.min(1, value));
          pcm[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
        }
      }
      this.port.postMessage(pcm, [pcm.buffer]);
    }
    return true;
  }
}

registerProcessor('learning-mic', LearningMic);
