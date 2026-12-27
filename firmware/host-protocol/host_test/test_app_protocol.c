#include "harness.h"
#include "app_protocol.h"
#include "config.h"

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

  /* Mở WS -> hello với đúng ngôn ngữ và audio_params khớp server/audio.js (format/frame_duration). */
  app_on_ws_open(&a, 0);
  CHECK(g.sent_count == 1);
  CHECK(strstr(g.sent[0], "\"type\":\"hello\"") != NULL);
  CHECK(strstr(g.sent[0], "\"source\":\"vi\"") != NULL);
  CHECK(strstr(g.sent[0], "\"target\":\"en\"") != NULL);
  CHECK(strstr(g.sent[0], "\"format\":\"pcm16\"") != NULL);
  CHECK(strstr(g.sent[0], "\"sample_rate\":16000") != NULL);
  CHECK(strstr(g.sent[0], "\"channels\":1") != NULL);
  CHECK(strstr(g.sent[0], "\"frame_duration\":20") != NULL);
  CHECK(strstr(g.sent[0], "pcm_s16le") == NULL);
  CHECK(strstr(g.sent[0], "frame_ms") == NULL);

  /* Chưa hello từ server thì PTT vẫn bị bỏ qua. */
  app_ptt(&a, 1, 50);
  CHECK(g.sent_count == 1);
  CHECK(app_can_stream_audio(&a) == 0);

  app_on_text(&a, "{\"type\":\"hello\",\"version\":5,\"max_frames\":2750}", 60);
  CHECK(a.connected == 1);
  CHECK(a.state == APP_STATE_IDLE);
  CHECK(a.max_turn_ms == AUDIO_MAX_TURN_MS);
  CHECK(app_can_stream_audio(&a) == 0);

  /* PTT nhấn -> listen start kèm source/target/turn_id/audio_params; nhả -> listen stop kèm turn_id. */
  app_ptt(&a, 1, 1000);
  CHECK(g.sent_count == 2);
  CHECK(strstr(g.sent[1], "\"type\":\"listen\"") != NULL);
  CHECK(strstr(g.sent[1], "\"state\":\"start\"") != NULL);
  CHECK(strstr(g.sent[1], "\"source\":\"vi\"") != NULL);
  CHECK(strstr(g.sent[1], "\"target\":\"en\"") != NULL);
  CHECK(strstr(g.sent[1], "\"turn_id\":\"t1\"") != NULL);
  CHECK(strstr(g.sent[1], "\"format\":\"pcm16\"") != NULL);
  CHECK(strstr(g.sent[1], "\"frame_duration\":20") != NULL);
  CHECK(a.state == APP_STATE_LISTENING);
  CHECK(app_can_stream_audio(&a) == 1);
  CHECK(g.replay_resets == 1);
  app_ptt(&a, 0, 2500);
  CHECK(g.sent_count == 3);
  CHECK_STR(g.sent[2], "{\"type\":\"listen\",\"state\":\"stop\",\"turn_id\":\"t1\"}");
  CHECK(a.state == APP_STATE_AWAITING);
  CHECK(app_can_stream_audio(&a) == 0);

  /* Kết quả lượt cũ (turn_id khác t1) đến muộn bị bỏ qua hoàn toàn. */
  app_on_text(&a, "{\"type\":\"stt\",\"text\":\"Cũ\",\"turn_id\":\"t_old\"}", 2550);
  CHECK_STR(a.last_source_text, "");
  app_on_text(&a, "{\"type\":\"tts\",\"state\":\"start\",\"turn_id\":\"t_old\"}", 2560);
  CHECK(a.state == APP_STATE_AWAITING);
  CHECK(g.play_starts == 0);

  /* Server trả stt -> translation -> tts start -> binary -> stop (turn_id t1) */
  app_on_text(&a, "{\"type\":\"stt\",\"text\":\"Xin chào\",\"turn_id\":\"t1\"}", 2600);
  CHECK_STR(a.last_source_text, "Xin chào");
  app_on_text(&a, "{\"type\":\"translation\",\"text\":\"Hello\",\"translatedText\":\"Hello\",\"matched\":true,"
                  "\"provider\":\"river\",\"model\":\"river-max\",\"turn_id\":\"t1\"}",
              2700);
  CHECK_STR(a.last_translation, "Hello");
  CHECK_STR(a.last_provider, "river");
  CHECK_STR(a.last_model, "river-max");
  CHECK(a.last_matched == 1);
  app_on_text(&a, "{\"type\":\"tts\",\"state\":\"start\",\"turn_id\":\"t1\"}", 2800);
  CHECK(a.state == APP_STATE_SPEAKING);
  CHECK(g.play_starts == 1);
  uint8_t chunk[640];
  memset(chunk, 1, sizeof(chunk));
  app_on_binary(&a, chunk, sizeof(chunk), 2810);
  app_on_binary(&a, chunk, sizeof(chunk), 2830);
  CHECK(g.played_bytes == 1280);
  app_on_text(&a, "{\"type\":\"tts\",\"state\":\"stop\",\"turn_id\":\"t1\"}", 3000);
  CHECK(a.state == APP_STATE_IDLE);
  CHECK(g.play_ends == 1 && g.play_aborted == 0);
  CHECK(a.turn_count == 1);

  /* Binary rơi rớt ngoài phiên SPEAKING bị bỏ qua. */
  app_on_binary(&a, chunk, sizeof(chunk), 3010);
  CHECK(g.played_bytes == 1280);

  /* Barge-in: đang SPEAKING (t2) mà nhấn PTT -> abort t2 + dừng phát + listen start t3. */
  app_ptt(&a, 1, 4000);
  app_ptt(&a, 0, 4500);
  app_on_text(&a, "{\"type\":\"tts\",\"state\":\"start\",\"turn_id\":\"t2\"}", 4600);
  CHECK(a.state == APP_STATE_SPEAKING);
  g.sent_count = 0;
  app_ptt(&a, 1, 5000);
  CHECK(g.sent_count == 2);
  CHECK_STR(g.sent[0], "{\"type\":\"abort\",\"turn_id\":\"t2\"}");
  CHECK(strstr(g.sent[1], "\"turn_id\":\"t3\"") != NULL);
  CHECK(g.play_aborted == 1);
  CHECK(a.state == APP_STATE_LISTENING);
  /* Ack stop aborted:true của t2 đến muộn KHÔNG được đổi trạng thái/đếm lượt của t3. */
  app_on_text(&a, "{\"type\":\"tts\",\"state\":\"stop\",\"aborted\":true,\"turn_id\":\"t2\"}", 5050);
  CHECK(a.state == APP_STATE_LISTENING);
  CHECK(a.turn_count == 1);

  /* Giới hạn 30 s: tick tự gửi listen stop cho t3. */
  g.sent_count = 0;
  app_tick(&a, 5000 + AUDIO_MAX_TURN_MS - 1);
  CHECK(g.sent_count == 0);
  CHECK(a.state == APP_STATE_LISTENING);
  app_tick(&a, 5000 + AUDIO_MAX_TURN_MS);
  CHECK(g.sent_count == 1);
  CHECK_STR(g.sent[0], "{\"type\":\"listen\",\"state\":\"stop\",\"turn_id\":\"t3\"}");
  CHECK(a.state == APP_STATE_AWAITING);

  /* Hết hạn chờ APP_AWAIT_TIMEOUT_MS (28 s < 30 s) -> gửi abort rồi về IDLE. */
  g.sent_count = 0;
  app_tick(&a, 5000 + AUDIO_MAX_TURN_MS + APP_AWAIT_TIMEOUT_MS - 1);
  CHECK(a.state == APP_STATE_AWAITING);
  CHECK(g.sent_count == 0);
  app_tick(&a, 5000 + AUDIO_MAX_TURN_MS + APP_AWAIT_TIMEOUT_MS);
  CHECK(a.state == APP_STATE_IDLE);
  CHECK(g.sent_count == 1);
  CHECK_STR(g.sent[0], "{\"type\":\"abort\",\"turn_id\":\"t3\"}");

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

  /* Đổi ngôn ngữ: ngoài 5 mã hoặc trùng nhau bị từ chối; mã hợp lệ dùng ở hello & listen.start. */
  app_set_languages(&a, "xx", "fr");
  CHECK_STR(a.source, "vi");
  CHECK_STR(a.target, "en");
  app_set_languages(&a, "vi", "vi");
  CHECK_STR(a.source, "vi");
  CHECK_STR(a.target, "en");
  app_set_languages(&a, "ko", "vi");
  g.sent_count = 0;
  app_on_ws_open(&a, 121000);
  CHECK(strstr(g.sent[0], "\"source\":\"ko\"") != NULL);
  CHECK(strstr(g.sent[0], "\"target\":\"vi\"") != NULL);

  /* Server hello trả max_frames nhỏ (500 frame = 10s) -> tự hạ max_turn_ms = 10000. */
  app_on_text(&a, "{\"type\":\"hello\",\"max_frames\":500}", 121100);
  CHECK(a.max_turn_ms == 10000U);

  /* Giới hạn cấu hình đồng bộ với gateway và ws_frame.h. */
  CHECK(AUDIO_GATEWAY_MAX_FRAMES == 3000U);
  CHECK(WS_TEXT_MAX == 32768);
  CHECK(APP_TEXT_MAX == 2048);

  /* session_turn_limit, session_renewal_failed, turn_capacity đều trả về IDLE và xóa active_turn_id. */
  app_ptt(&a, 1, 130000);
  CHECK(a.state == APP_STATE_LISTENING);
  app_on_text(&a, "{\"type\":\"error\",\"code\":\"session_turn_limit\"}", 130100);
  CHECK(a.state == APP_STATE_IDLE);
  CHECK(a.active_turn_id[0] == '\0');

  app_ptt(&a, 1, 131000);
  CHECK(a.state == APP_STATE_LISTENING);
  app_on_text(&a, "{\"type\":\"error\",\"code\":\"session_renewal_failed\"}", 131100);
  CHECK(a.state == APP_STATE_IDLE);
  CHECK(a.active_turn_id[0] == '\0');

  app_ptt(&a, 1, 132000);
  app_ptt(&a, 0, 132100);
  CHECK(a.state == APP_STATE_AWAITING);
  app_on_text(&a, "{\"type\":\"error\",\"code\":\"turn_capacity\"}", 132200);
  CHECK(a.state == APP_STATE_IDLE);
  CHECK(a.active_turn_id[0] == '\0');

  /* app_init với ngôn ngữ sai -> mặc định vi -> en. */
  reset();
  app_init(&a, &a.cb, "zz", "qq");
  CHECK_STR(a.source, "vi");
  CHECK_STR(a.target, "en");

  return harness_summary("test_app_protocol");
}
