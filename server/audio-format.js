'use strict';

const AUDIO = Object.freeze({ format: 'pcm16', sample_rate: 16000, channels: 1, frame_duration: 20 });
const PCM_BYTES_PER_SECOND = AUDIO.sample_rate * AUDIO.channels * 2;
const FRAME_BYTES = PCM_BYTES_PER_SECOND * AUDIO.frame_duration / 1000;
const MAX_AUDIO_SECONDS = 60;

module.exports = { AUDIO, PCM_BYTES_PER_SECOND, FRAME_BYTES, MAX_AUDIO_SECONDS };
