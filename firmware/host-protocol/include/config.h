#pragma once

/* Gateway mặc định (Render). Có thể ghi đè bằng -DMRBIT_GATEWAY_HOST=... khi build. */
#ifndef MRBIT_GATEWAY_HOST
#define MRBIT_GATEWAY_HOST "mrbit-iot.onrender.com"
#endif
#ifndef MRBIT_GATEWAY_PORT
#define MRBIT_GATEWAY_PORT 443
#endif
#ifndef MRBIT_GATEWAY_PATH
#define MRBIT_GATEWAY_PATH "/ws/audio"
#endif

#define MRBIT_FW_VERSION "6.0.0"

/* Ngôn ngữ mặc định khi NVS chưa có (gateway nhận vi, ko, en, zh, ru). */
#define MRBIT_DEFAULT_SOURCE "vi"
#define MRBIT_DEFAULT_TARGET "en"

/* Kích thước khung audio: 20 ms PCM16 LE mono 16 kHz = 640 byte (server/ws-audio.js WS_AUDIO_FRAME_BYTES). */
#define AUDIO_SAMPLE_RATE      16000
#define AUDIO_FRAME_MS         20
#define AUDIO_FRAME_BYTES      640
/* Gateway giới hạn 30 s audio mỗi lượt (WS_MAX_AUDIO_SECONDS mặc định). */
#define AUDIO_MAX_TURN_MS      30000

/* Bộ đệm phát lại TTS gần nhất (PSRAM): 16 kHz * 2 byte = 32 KB/s -> 512 KB ≈ 16 s. */
#define REPLAY_BUFFER_BYTES    (512 * 1024)

/* Độ dài tối đa một tin nhắn JSON từ server (transcript + bản dịch). */
#define WS_TEXT_MAX            4096
/* Khung WebSocket tối đa chấp nhận (payload). */
#define WS_FRAME_MAX           16384

#define NVS_NAMESPACE          "mrbit"
#define CONFIG_AP_PREFIX       "MRBIT-ES3C28P-"
#define CONFIG_AP_TIMEOUT_MS   (10 * 60 * 1000UL)
#define WIFI_CONNECT_TIMEOUT_MS 15000UL
