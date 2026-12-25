#include "harness.h"
#include "app_protocol.h"

#include <string.h>

typedef struct {
  char sent[32][256];
  int sent_count;
  size_t bin_bytes;
  int bin_count;
  int play_starts;
  int play_ends;
  int play_aborted;
  size_t played_bytes;
  int replay_resets;
  char status[256];
  int state_changes;
  app_state_t last_state;
} spy_t;

static spy_t g;

static void on_send_text(void *ctx, const char *json) {
  (void)ctx;
  if (g.sent_count < 32) snprintf(g.sent[g.sent_count], sizeof(g.sent[0]), "%s", json);
  g.sent_count++;
}
static void on_send_binary(void *ctx, const uint8_t *d, size_t n) {
  (void)ctx;
  (void)d;
  g.bin_bytes += n;
  g.bin_count++;
}
static void on_play_start(void *ctx) {
  (void)ctx;
  g.play_starts++;
}
static void on_play_pcm(void *ctx, const uint8_t *d, size_t n) {
  (void)ctx;
  (void)d;
  g.played_bytes += n;
}
static void on_play_end(void *ctx, int aborted) {
  (void)ctx;
  g.play_ends++;
  g.play_aborted = aborted;
}
static void on_replay_reset(void *ctx) {
  (void)ctx;
  g.replay_resets++;
}
static void on_status(void *ctx, const char *line) {
  (void)ctx;
  snprintf(g.status, sizeof(g.status), "%s", line);
}
static void on_state(void *ctx, app_state_t st) {
  (void)ctx;
  g.state_changes++;
  g.last_state = st;
}

static app_t a;

static void reset(void) {
  memset(&g, 0, sizeof(g));
  app_callbacks_t cb = {NULL, on_send_text, on_send_binary, on_play_start, on_play_pcm,
                        on_play_end,   on_replay_reset,  on_status,   on_state};
  app_init(&a, &cb, "vi", "en");
}

int main(void) {
  reset();

  /* Chưa kết nối: PTT không làm gì. */
  app_ptt(&a, 1, 100);
  CHECK(g.sent_count == 0);
  CHECK(a.state == APP_STATE_IDLE);

  /* Mở WS -> hello với đúng ngôn ngữ và audio_params PCM16 16k. */
  app_on_ws_open(&a, 0);
  CHECK(g.sent_count == 1);
  CHECK(strstr(g.sent[0], "\"type\":\"hello\"") != NULL);
  CHECK(strstr(g.sent[0], "\"source\":\"vi\"") != NULL);
  CHECK(strstr(g.sent[0], "\"target\":\"en\"") != NULL);
  CHECK(strstr(g.sent[0], "\"codec\":\"pcm_s16le\"") != NULL);
  CHECK(strstr(g.sent[0], "\"sample_rate\":16000") != NULL);
  CHECK(strstr(g.sent[0], "\"channels\":1") != NULL);
  CHECK(strstr(g.sent[0], "\"frame_ms\":20") != NULL);

  /* Chưa hello từ server thì PTT vẫn bị bỏ qua. */
  app_ptt(&a, 1, 50);
  CHECK(g.sent_count == 1);
  CHECK(app_can_stream_audio(&a) == 0);

  app_on_text(&a, "{\"type\":\"hello\",\"version\":2}", 60);
  CHECK(a.connected == 1);
  CHECK(a.state == APP_STATE_IDLE);
  CHECK(app_can_stream_audio(&a) == 0);

  /* PTT nhấn -> listen start, cho phép stream; nhả -> listen stop, chờ. */
  app_ptt(&a, 1, 1000);
  CHECK(g.sent_count == 2);
  CHECK_STR(g.sent[1], "{\"type\":\"listen\",\"state\":\"start\"}");
  CHECK(a.state == APP_STATE_LISTENING);
  CHECK(app_can_stream_audio(&a) == 1);
  CHECK(g.replay_resets == 1);
  app_ptt(&a, 0, 2500);
  CHECK(g.sent_count == 3);
  CHECK_STR(g.sent[2], "{\"type\":\"listen\",\"state\":\"stop\"}");
  CHECK(a.state == APP_STATE_AWAITING);
  CHECK(app_can_stream_audio(&a) == 0);

  /* Server trả stt -> translation -> tts start -> binary -> stop */
  app_on_text(&a, "{\"type\":\"stt\",\"text\":\"Xin chào\"}", 2600);
  CHECK_STR(a.last_source_text, "Xin chào");
  app_on_text(&a, "{\"type\":\"translation\",\"text\":\"Xin chào\",\"translatedText\":\"Hello\",\"matched\":true,"
                  "\"provider\":\"river\",\"model\":\"river-max\"}",
              2700);
  CHECK_STR(a.last_translation, "Hello");
  CHECK_STR(a.last_provider, "river");
  CHECK_STR(a.last_model, "river-max");
  CHECK(a.last_matched == 1);
  app_on_text(&a, "{\"type\":\"tts\",\"state\":\"start\"}", 2800);
  CHECK(a.state == APP_STATE_SPEAKING);
  CHECK(g.play_starts == 1);
  uint8_t chunk[640];
  memset(chunk, 1, sizeof(chunk));
  app_on_binary(&a, chunk, sizeof(chunk), 2810);
  app_on_binary(&a, chunk, sizeof(chunk), 2830);
  CHECK(g.played_bytes == 1280);
  app_on_text(&a, "{\"type\":\"tts\",\"state\":\"stop\"}", 3000);
  CHECK(a.state == APP_STATE_IDLE);
  CHECK(g.play_ends == 1 && g.play_aborted == 0);
  CHECK(a.turn_count == 1);

  /* Binary ngoài phiên SPEAKING bị bỏ qua. */
  app_on_binary(&a, chunk, sizeof(chunk), 3010);
  CHECK(g.played_bytes == 1280);

  /* Barge-in: đang SPEAKING mà nhấn PTT -> abort + dừng phát + listen start. */
  app_ptt(&a, 1, 4000);
  app_ptt(&a, 0, 4500);
  app_on_text(&a, "{\"type\":\"tts\",\"state\":\"start\"}", 4600);
  CHECK(a.state == APP_STATE_SPEAKING);
  g.sent_count = 0;
  app_ptt(&a, 1, 5000);
  CHECK(g.sent_count == 2);
  CHECK_STR(g.sent[0], "{\"type\":\"abort\"}");
  CHECK_STR(g.sent[1], "{\"type\":\"listen\",\"state\":\"start\"}");
  CHECK(g.play_aborted == 1);
  CHECK(a.state == APP_STATE_LISTENING);
  /* Ack stop aborted:true đến muộn KHÔNG được đổi trạng thái/đếm lượt. */
  app_on_text(&a, "{\"type\":\"tts\",\"state\":\"stop\",\"aborted\":true}", 5050);
  CHECK(a.state == APP_STATE_LISTENING);
  CHECK(a.turn_count == 1);

  /* Giới hạn 30 s: tick tự gửi listen stop. */
  g.sent_count = 0;
  app_tick(&a, 5000 + 29999);
  CHECK(g.sent_count == 0);
  CHECK(a.state == APP_STATE_LISTENING);
  app_tick(&a, 5000 + 30000);
  CHECK(g.sent_count == 1);
  CHECK_STR(g.sent[0], "{\"type\":\"listen\",\"state\":\"stop\"}");
  CHECK(a.state == APP_STATE_AWAITING);

  /* Hết hạn chờ 45 s -> về IDLE. */
  app_tick(&a, 35000 + 44999);
  CHECK(a.state == APP_STATE_AWAITING);
  app_tick(&a, 35000 + 45000);
  CHECK(a.state == APP_STATE_IDLE);

  /* matched:false -> server gửi tts skipped unmatched; không phát, về IDLE. */
  app_ptt(&a, 1, 90000);
  app_ptt(&a, 0, 91000);
  app_on_text(&a, "{\"type\":\"translation\",\"translatedText\":\"\",\"matched\":false,\"provider\":\"none\"}", 91200);
  CHECK(a.last_matched == 0);
  app_on_text(&a, "{\"type\":\"tts\",\"state\":\"skipped\",\"reason\":\"unmatched\"}", 91300);
  CHECK(a.state == APP_STATE_IDLE);
  CHECK(g.play_starts == 2); /* lượt 1 + barge-in; skipped không gọi play_start */
  CHECK(a.turn_count == 2);  /* lượt 1 + lượt skipped (không tính lượt bị abort) */
  CHECK(strstr(g.status, "Không có bản dịch") != NULL);

  /* Lỗi busy khi đang nghe -> về IDLE với thông báo. */
  app_ptt(&a, 1, 100000);
  CHECK(a.state == APP_STATE_LISTENING);
  app_on_text(&a, "{\"type\":\"error\",\"code\":\"busy\",\"message\":\"…\"}", 100100);
  CHECK(a.state == APP_STATE_IDLE);
  app_ptt(&a, 0, 100200);
  CHECK(g.sent_count >= 1);

  /* rate_limited giữ nguyên trạng thái, báo lỗi. */
  app_ptt(&a, 1, 110000);
  app_on_text(&a, "{\"type\":\"error\",\"code\":\"rate_limited\"}", 110100);
  CHECK(a.state == APP_STATE_LISTENING);
  CHECK(strstr(g.status, "giới hạn") != NULL);
  app_ptt(&a, 0, 110200);

  /* Đóng WS -> về IDLE, ngắt kết nối. */
  app_on_ws_close(&a, 120000);
  CHECK(a.connected == 0);
  CHECK(a.state == APP_STATE_IDLE);

  /* Đổi ngôn ngữ: ngoài 5 mã bị từ chối; mã hợp lệ dùng ở hello kế tiếp. */
  app_set_languages(&a, "xx", "fr");
  CHECK_STR(a.source, "vi");
  CHECK_STR(a.target, "en");
  app_set_languages(&a, "vi", "ko");
  g.sent_count = 0;
  app_on_ws_open(&a, 121000);
  CHECK(strstr(g.sent[0], "\"target\":\"ko\"") != NULL);

  /* app_init với ngôn ngữ sai -> mặc định vi -> en. */
  reset();
  app_init(&a, &a.cb, "zz", "qq");
  CHECK_STR(a.source, "vi");
  CHECK_STR(a.target, "en");

  return harness_summary("test_app_protocol");
}
