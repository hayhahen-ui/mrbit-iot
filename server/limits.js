'use strict';

// Single source of truth for gateway voice/protocol limits, tolerances, and timeouts
// aligned with the merged Hyper b8b7a98 + GPT stack (c8240c0 / 0c8f994).
// Keep aligned with firmware/include/config.h, firmware/include/ws_frame.h,
// firmware/host-protocol/include/config.h, firmware/host-protocol/include/app_protocol.h,
// .env.example, and render.yaml.

const AUDIO = Object.freeze({
  format: 'pcm16',
  sample_rate: 16000,
  channels: 1,
  frame_duration: 20
});

const BYTES_PER_SAMPLE = 2;
const FRAME_BYTES = (AUDIO.sample_rate * BYTES_PER_SAMPLE * AUDIO.channels * AUDIO.frame_duration) / 1000; // 640
const PCM_BYTES_PER_SEC = AUDIO.sample_rate * BYTES_PER_SAMPLE * AUDIO.channels; // 32000
const WS_FRAMES_PER_SECOND = 1000 / AUDIO.frame_duration; // 50

const MAX_TEXT_LENGTH = 2000;
const MAX_HTTP_BODY_BYTES = 16 * 1024;

const WS_MAX_CONNECTIONS_DEFAULT = 16;
const WS_MAX_CONNECTIONS_MAX = 128;

// Gateway accepts up to 60s (3000 frames of 20ms), defaulting to 55s (2750 frames).
// Firmware caps local PTT to 30s (1500 frames) or any smaller hello.max_frames.
const WS_MAX_AUDIO_SECONDS_MIN = 1;
const WS_MAX_AUDIO_SECONDS_DEFAULT = 55;
const WS_MAX_AUDIO_SECONDS_MAX = 60;
const WS_MAX_AUDIO_FRAMES_DEFAULT = WS_MAX_AUDIO_SECONDS_DEFAULT * WS_FRAMES_PER_SECOND; // 2750
const WS_MAX_AUDIO_FRAMES_MAX = WS_MAX_AUDIO_SECONDS_MAX * WS_FRAMES_PER_SECOND; // 3000

const WS_MAX_FRAME_BYTES_DEFAULT = 16384;
const WS_MAX_FRAME_BYTES_MAX = 65536;
const WS_RX_TEXT_MAX_BYTES = 16384;
const WS_TX_TEXT_MAX_BYTES = 32768;
const WS_TX_BINARY_MAX_BYTES = 4096;
const WS_CTRL_FRAME_MAX_BYTES = 125;

const WS_HEARTBEAT_MS_MIN = 50;
const WS_HEARTBEAT_MS_DEFAULT = 30000;
const WS_HEARTBEAT_MS_MAX = 120000;

const WS_PCM_IDLE_MS_MIN = 50;
const WS_PCM_IDLE_MS_DEFAULT = 15000;
const WS_PCM_IDLE_MS_MAX = 30000;

// Total per-turn post-stop processing deadline strictly < 30s (firmware waits 28s).
const WS_TURN_TIMEOUT_MS_MIN = 50;
const WS_TURN_TIMEOUT_MS_DEFAULT = 25000;
const WS_TURN_TIMEOUT_MS_MAX = 29500;

const WS_DRAIN_TIMEOUT_MS_MIN = 20;
const WS_DRAIN_TIMEOUT_MS_DEFAULT = 5000;
const WS_DRAIN_TIMEOUT_MS_MAX = 29500;

const WS_STRAY_PCM_DROP_MS_MIN = 50;
const WS_STRAY_PCM_DROP_MS_DEFAULT = 2000;
const WS_STRAY_PCM_DROP_MS_MAX = 10000;

const WS_MAX_TURNS_PER_SESSION_MIN = 1;
const WS_MAX_TURNS_PER_SESSION_DEFAULT = 100;
const WS_MAX_TURNS_PER_SESSION_MAX = 1000;

const SPEECH_TIMEOUT_MS_MIN = 50;
const SPEECH_TIMEOUT_MS_DEFAULT = 20000;
const SPEECH_TIMEOUT_MS_MAX = 90000;

const DEEPGRAM_TIMEOUT_MS_DEFAULT = 2500;
const DEEPGRAM_KEEPALIVE_MS_MIN = 25;
const DEEPGRAM_KEEPALIVE_MS_DEFAULT = 4000;
const DEEPGRAM_KEEPALIVE_MS_MAX = 8000;
const DEEPGRAM_MAX_BUFFERED_BYTES_DEFAULT = 512 * 1024;
const DEEPGRAM_MAX_REPLAY_BYTES_MAX = WS_MAX_AUDIO_SECONDS_MAX * PCM_BYTES_PER_SEC;
const DEEPGRAM_MAX_RESULT_BYTES = 64 * 1024;

// GPT stack duration validation contract:
// - Metadata.duration must match sent PCM bytes within 5 ms (rejects even a single 20 ms dropped frame).
// - Final speech end allows 5 ms rounding plus up to one trailing 20 ms frame (capped at 10% for short clips).
// - DURATION_EPS_SEC absorbs IEEE-754 representation error at exact boundaries (e.g. 1.005 - 1.0).
const METADATA_DURATION_TOLERANCE_SEC = 0.005;
const FINAL_TAIL_BASE_TOLERANCE_SEC = 0.005;
const FINAL_TAIL_MAX_FRAME_SLACK_SEC = 0.020;
const FINAL_TAIL_MAX_RATIO = 0.1;
const DURATION_EPS_SEC = 1e-6;

function validateAudioDuration(expectedSec, actualSec) {
  if (!Number.isFinite(actualSec)) {
    return { ok: false, reason: 'missing_metadata', toleranceSec: METADATA_DURATION_TOLERANCE_SEC };
  }
  if (!Number.isFinite(expectedSec) || expectedSec <= 0) {
    return { ok: actualSec >= 0, reason: actualSec >= 0 ? null : 'duration_short', toleranceSec: METADATA_DURATION_TOLERANCE_SEC };
  }
  if (actualSec <= 0) {
    return { ok: false, reason: 'duration_short', toleranceSec: METADATA_DURATION_TOLERANCE_SEC };
  }
  const delta = actualSec - expectedSec;
  if (delta < -(METADATA_DURATION_TOLERANCE_SEC + DURATION_EPS_SEC)) {
    return { ok: false, reason: 'duration_short', toleranceSec: METADATA_DURATION_TOLERANCE_SEC };
  }
  if (delta > METADATA_DURATION_TOLERANCE_SEC + DURATION_EPS_SEC) {
    return { ok: false, reason: 'duration_mismatch', toleranceSec: METADATA_DURATION_TOLERANCE_SEC };
  }
  return { ok: true, reason: null, toleranceSec: METADATA_DURATION_TOLERANCE_SEC };
}

function finalTailToleranceSec(expectedSec) {
  const safeExpected = Number.isFinite(expectedSec) && expectedSec > 0 ? expectedSec : 0;
  return FINAL_TAIL_BASE_TOLERANCE_SEC + Math.min(FINAL_TAIL_MAX_FRAME_SLACK_SEC, safeExpected * FINAL_TAIL_MAX_RATIO);
}

module.exports = {
  AUDIO,
  FRAME_BYTES,
  PCM_BYTES_PER_SEC,
  WS_FRAMES_PER_SECOND,
  MAX_TEXT_LENGTH,
  MAX_HTTP_BODY_BYTES,
  WS_MAX_CONNECTIONS_DEFAULT,
  WS_MAX_CONNECTIONS_MAX,
  WS_MAX_AUDIO_SECONDS_MIN,
  WS_MAX_AUDIO_SECONDS_DEFAULT,
  WS_MAX_AUDIO_SECONDS_MAX,
  WS_MAX_AUDIO_FRAMES_DEFAULT,
  WS_MAX_AUDIO_FRAMES_MAX,
  WS_MAX_FRAME_BYTES_DEFAULT,
  WS_MAX_FRAME_BYTES_MAX,
  WS_RX_TEXT_MAX_BYTES,
  WS_TX_TEXT_MAX_BYTES,
  WS_TX_BINARY_MAX_BYTES,
  WS_CTRL_FRAME_MAX_BYTES,
  WS_HEARTBEAT_MS_MIN,
  WS_HEARTBEAT_MS_DEFAULT,
  WS_HEARTBEAT_MS_MAX,
  WS_PCM_IDLE_MS_MIN,
  WS_PCM_IDLE_MS_DEFAULT,
  WS_PCM_IDLE_MS_MAX,
  WS_TURN_TIMEOUT_MS_MIN,
  WS_TURN_TIMEOUT_MS_DEFAULT,
  WS_TURN_TIMEOUT_MS_MAX,
  WS_DRAIN_TIMEOUT_MS_MIN,
  WS_DRAIN_TIMEOUT_MS_DEFAULT,
  WS_DRAIN_TIMEOUT_MS_MAX,
  WS_STRAY_PCM_DROP_MS_MIN,
  WS_STRAY_PCM_DROP_MS_DEFAULT,
  WS_STRAY_PCM_DROP_MS_MAX,
  WS_MAX_TURNS_PER_SESSION_MIN,
  WS_MAX_TURNS_PER_SESSION_DEFAULT,
  WS_MAX_TURNS_PER_SESSION_MAX,
  SPEECH_TIMEOUT_MS_MIN,
  SPEECH_TIMEOUT_MS_DEFAULT,
  SPEECH_TIMEOUT_MS_MAX,
  DEEPGRAM_TIMEOUT_MS_DEFAULT,
  DEEPGRAM_KEEPALIVE_MS_MIN,
  DEEPGRAM_KEEPALIVE_MS_DEFAULT,
  DEEPGRAM_KEEPALIVE_MS_MAX,
  DEEPGRAM_MAX_BUFFERED_BYTES_DEFAULT,
  DEEPGRAM_MAX_REPLAY_BYTES_MAX,
  DEEPGRAM_MAX_RESULT_BYTES,
  METADATA_DURATION_TOLERANCE_SEC,
  FINAL_TAIL_BASE_TOLERANCE_SEC,
  FINAL_TAIL_MAX_FRAME_SLACK_SEC,
  FINAL_TAIL_MAX_RATIO,
  DURATION_EPS_SEC,
  validateAudioDuration,
  finalTailToleranceSec
};
