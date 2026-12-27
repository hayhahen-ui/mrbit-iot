'use strict';

// Single source of truth for gateway voice/protocol limits, tolerances, and timeouts.
// Keep aligned with firmware/include/config.h, firmware/include/ws_frame.h,
// firmware/host-protocol/include/config.h, .env.example, and render.yaml.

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

// Gateway max audio length per turn (firmware caps local PTT to 30s = 1500 frames
// and honors any smaller hello.max_frames). Max 55s = 2750 frames.
const WS_MAX_AUDIO_SECONDS_MIN = 1;
const WS_MAX_AUDIO_SECONDS_DEFAULT = 55;
const WS_MAX_AUDIO_SECONDS_MAX = 55;
const WS_MAX_AUDIO_FRAMES_MAX = WS_MAX_AUDIO_SECONDS_MAX * WS_FRAMES_PER_SECOND; // 2750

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

// Total per-turn processing deadline strictly < 30s (firmware waits 28s).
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

const DEEPGRAM_KEEPALIVE_MS_MIN = 25;
const DEEPGRAM_KEEPALIVE_MS_DEFAULT = 4000;
const DEEPGRAM_KEEPALIVE_MS_MAX = 8000;
const DEEPGRAM_MAX_BUFFERED_BYTES_DEFAULT = 512 * 1024;
const DEEPGRAM_MAX_REPLAY_BYTES_MAX = WS_MAX_AUDIO_SECONDS_MAX * PCM_BYTES_PER_SEC;
const DEEPGRAM_MAX_RESULT_BYTES = 64 * 1024;

// Duration tolerance: allow max(50ms, min(500ms, 5% of expected duration)).
// 50ms floor accommodates 1-frame rounding (0.02s -> 0.06s) while rejecting
// half-truncated streams on longer utterances (e.g. 0.30s vs 0.60s or 5s vs 10s).
const DURATION_TOLERANCE_MIN_SEC = 0.05;
const DURATION_TOLERANCE_RATIO = 0.05;
const DURATION_TOLERANCE_MAX_SEC = 0.5;
const DURATION_EPS_SEC = 1e-6;

// Final transcript timestamp coverage check and segment overlap epsilon.
const FINAL_COVERAGE_MIN_RATIO = 0.9;
const FINAL_COVERAGE_EPS_SEC = 0.005;
const FINAL_TIMING_EPS_SEC = 0.001;

function durationToleranceSec(expectedSec) {
  if (!Number.isFinite(expectedSec) || expectedSec <= 0) return DURATION_TOLERANCE_MIN_SEC;
  return Math.min(
    DURATION_TOLERANCE_MAX_SEC,
    Math.max(DURATION_TOLERANCE_MIN_SEC, expectedSec * DURATION_TOLERANCE_RATIO)
  );
}

function validateAudioDuration(expectedSec, actualSec) {
  if (!Number.isFinite(actualSec)) {
    return { ok: false, reason: 'missing_metadata', toleranceSec: durationToleranceSec(expectedSec) };
  }
  const toleranceSec = durationToleranceSec(expectedSec);
  if (!Number.isFinite(expectedSec) || expectedSec <= 0) {
    return { ok: actualSec >= 0, reason: actualSec >= 0 ? null : 'duration_short', toleranceSec };
  }
  if (actualSec <= 0) {
    return { ok: false, reason: 'duration_short', toleranceSec };
  }
  const delta = actualSec - expectedSec;
  if (delta < -(toleranceSec + DURATION_EPS_SEC)) {
    return { ok: false, reason: 'duration_short', toleranceSec };
  }
  if (delta > toleranceSec + DURATION_EPS_SEC) {
    return { ok: false, reason: 'duration_mismatch', toleranceSec };
  }
  return { ok: true, reason: null, toleranceSec };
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
  DEEPGRAM_KEEPALIVE_MS_MIN,
  DEEPGRAM_KEEPALIVE_MS_DEFAULT,
  DEEPGRAM_KEEPALIVE_MS_MAX,
  DEEPGRAM_MAX_BUFFERED_BYTES_DEFAULT,
  DEEPGRAM_MAX_REPLAY_BYTES_MAX,
  DEEPGRAM_MAX_RESULT_BYTES,
  DURATION_TOLERANCE_MIN_SEC,
  DURATION_TOLERANCE_RATIO,
  DURATION_TOLERANCE_MAX_SEC,
  DURATION_EPS_SEC,
  FINAL_COVERAGE_MIN_RATIO,
  FINAL_COVERAGE_EPS_SEC,
  FINAL_TIMING_EPS_SEC,
  durationToleranceSec,
  validateAudioDuration
};
