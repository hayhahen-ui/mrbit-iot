#pragma once
#include <stddef.h>
#include <stdint.h>

/* Máy trạng thái phiên thoại 2 chiều với gateway /ws/audio (bán song công qua PTT).
 * Thuần C: mọi tác dụng phụ (gửi WS, phát loa, cập nhật màn hình) đi qua app_callbacks_t.
 * Thời gian truyền vào dưới dạng now_ms (không gọi HAL) để test trên host. */

typedef enum {
  APP_STATE_IDLE = 0,     /* đã hello, chờ PTT */
  APP_STATE_LISTENING,    /* PTT giữ, đang gửi PCM 20 ms */
  APP_STATE_AWAITING,     /* đã gửi listen stop, chờ stt/translation/tts */
  APP_STATE_SPEAKING      /* đang nhận/phát TTS (tts start..stop) */
} app_state_t;

typedef struct {
  void *ctx;
  void (*send_text)(void *ctx, const char *json);
  void (*send_binary)(void *ctx, const uint8_t *data, size_t len);
  void (*play_start)(void *ctx);
  void (*play_pcm)(void *ctx, const uint8_t *pcm, size_t len);
  void (*play_end)(void *ctx, int aborted);
  void (*replay_reset)(void *ctx);
  void (*status)(void *ctx, const char *line);
  void (*state)(void *ctx, app_state_t state);
} app_callbacks_t;

/* 2048 byte: đủ cho 2000 ký tự ASCII + null terminator mà vẫn an toàn trên stack MCU. */
#define APP_TEXT_MAX 2048

typedef struct {
  app_state_t state;
  char source[8];
  char target[8];
  int connected;       /* đã nhận hello từ server */
  uint32_t listen_started_ms;
  uint32_t stop_ms;
  uint32_t max_turn_ms;
  uint32_t turn_count;
  uint32_t turn_seq;
  char active_turn_id[24];
  char last_source_text[APP_TEXT_MAX];
  char last_translation[APP_TEXT_MAX];
  char last_provider[24];
  char last_model[64];
  int last_matched;
  char last_error[48];
  app_callbacks_t cb;
} app_t;

void app_init(app_t *a, const app_callbacks_t *cb, const char *source, const char *target);

/* Kết nối WS vừa mở: gửi hello. */
void app_on_ws_open(app_t *a, uint32_t now_ms);
/* Kết nối WS đóng: dừng phát, về IDLE, chờ main kết nối lại. */
void app_on_ws_close(app_t *a, uint32_t now_ms);
/* Tin nhắn JSON từ server. */
void app_on_text(app_t *a, const char *json, uint32_t now_ms);
/* Khung nhị phân từ server (chunk PCM16 LE của TTS). */
void app_on_binary(app_t *a, const uint8_t *data, size_t len, uint32_t now_ms);
/* Nút PTT (bán song công): pressed=1 khi nhấn, 0 khi nhả. */
void app_ptt(app_t *a, int pressed, uint32_t now_ms);
/* Gọi định kỳ: tự dừng lượt nghe ở giới hạn lượt và gửi abort khi hết hạn chờ. */
void app_tick(app_t *a, uint32_t now_ms);
/* 1 nếu được phép đẩy khung PCM 640 byte lên WS. */
int app_can_stream_audio(const app_t *a);
/* Đổi ngôn ngữ đối tác (gửi kèm trong listen start kế tiếp). */
void app_set_languages(app_t *a, const char *source, const char *target);
