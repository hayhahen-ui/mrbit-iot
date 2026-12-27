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

/* Kích thước khung audio: 20 ms PCM16 LE mono 16 kHz = 640 byte (server/speech.js FRAME_BYTES). */
#define AUDIO_SAMPLE_RATE      16000
#define AUDIO_FRAME_MS         20
#define AUDIO_FRAME_BYTES      640
/* Đồng bộ với firmware/include/config.h, firmware/include/ws_frame.h và gateway /ws/audio:
 * - Gateway WS_MAX_AUDIO_SECONDS mặc định 55 s (2750 frame), tối đa 60 s (3000 frame).
 * - Giới hạn PTT mỗi lượt 30 s (<= gateway 55 s/60 s), tự hạ theo hello.max_frames.
 * - Giữ tail 180 ms (150..200 ms) khi nhả PTT để xả nốt âm cuối.
 * - Chờ kết quả tối đa 28 s (< 30 s, trên deadline 25 s của gateway; trần 29.5 s), hết hạn gửi abort. */
#define AUDIO_GATEWAY_MAX_SECONDS  60U
#define AUDIO_GATEWAY_MAX_FRAMES   (AUDIO_GATEWAY_MAX_SECONDS * (1000U / AUDIO_FRAME_MS))
#define AUDIO_MAX_TURN_MS          30000U
#define AUDIO_TAIL_MS              180U
#define APP_AWAIT_TIMEOUT_MS       28000U
#define WS_TURN_TIMEOUT_DEFAULT_MS 25000U
#define WS_TURN_TIMEOUT_MAX_MS     29500U
#define WS_MAX_TURNS_PER_SESSION   100U
#define APP_MAX_TEXT_CHARS         2000
#define WS_HEARTBEAT_MS            30000U
#define WS_PING_INTERVAL_MS        15000U
#define WS_STABLE_SESSION_MS       30000U

/* Bộ đệm phát lại TTS gần nhất (PSRAM): 16 kHz * 2 byte = 32 KB/s -> 512 KB ≈ 16 s. */
#define REPLAY_BUFFER_BYTES    (512 * 1024)

/* Độ dài tối đa một tin nhắn JSON từ server (transcript + bản dịch), khớp ws_frame.h / WS_TX_TEXT_MAX_BYTES. */
#define WS_TEXT_MAX            32768
#define WS_RX_TEXT_MAX         16384
#define WS_TX_BINARY_MAX       4096
/* Khung WebSocket tối đa chấp nhận (payload). */
#define WS_FRAME_MAX           16384

#define NVS_NAMESPACE          "mrbit"
#define CONFIG_AP_PREFIX       "MRBIT-ES3C28P-"
#define CONFIG_AP_TIMEOUT_MS   (10 * 60 * 1000UL)
#define WIFI_CONNECT_TIMEOUT_MS 15000UL
