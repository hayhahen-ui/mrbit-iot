#include "app_protocol.h"

#include <stdio.h>
#include <string.h>

#include "config.h"
#include "json_lite.h"

#define APP_AWAIT_TIMEOUT_MS 45000U

static int lang_ok(const char *s) {
  static const char *const allowed[] = {"vi", "ko", "en", "zh", "ru"};
  for (size_t i = 0; i < sizeof(allowed) / sizeof(allowed[0]); i++) {
    if (strcmp(s, allowed[i]) == 0) return 1;
  }
  return 0;
}

static void copy_str(char *dst, size_t cap, const char *src) {
  if (!dst || cap == 0) return;
  if (!src) src = "";
  size_t i = 0;
  for (; src[i] && i + 1 < cap; i++) dst[i] = src[i];
  dst[i] = '\0';
}

static void set_state(app_t *a, app_state_t st) {
  if (a->state == st) return;
  a->state = st;
  if (a->cb.state) a->cb.state(a->cb.ctx, st);
}

static void status(app_t *a, const char *line) {
  if (a->cb.status) a->cb.status(a->cb.ctx, line);
}

static void send_text(app_t *a, const char *json) {
  if (a->cb.send_text) a->cb.send_text(a->cb.ctx, json);
}

static void send_hello(app_t *a) {
  char buf[256];
  snprintf(buf, sizeof(buf),
           "{\"type\":\"hello\",\"source\":\"%s\",\"target\":\"%s\","
           "\"audio_params\":{\"codec\":\"pcm_s16le\",\"sample_rate\":%d,\"channels\":1,\"frame_ms\":%d}}",
           a->source, a->target, AUDIO_SAMPLE_RATE, AUDIO_FRAME_MS);
  send_text(a, buf);
}

void app_init(app_t *a, const app_callbacks_t *cb, const char *source, const char *target) {
  memset(a, 0, sizeof(*a));
  if (cb) a->cb = *cb;
  copy_str(a->source, sizeof(a->source), (source && lang_ok(source)) ? source : MRBIT_DEFAULT_SOURCE);
  copy_str(a->target, sizeof(a->target), (target && lang_ok(target)) ? target : MRBIT_DEFAULT_TARGET);
  a->state = APP_STATE_IDLE;
}

void app_set_languages(app_t *a, const char *source, const char *target) {
  if (source && lang_ok(source)) copy_str(a->source, sizeof(a->source), source);
  if (target && lang_ok(target)) copy_str(a->target, sizeof(a->target), target);
}

void app_on_ws_open(app_t *a, uint32_t now_ms) {
  (void)now_ms;
  a->connected = 0;
  send_hello(a);
  status(a, "Đang bắt tay…");
}

void app_on_ws_close(app_t *a, uint32_t now_ms) {
  (void)now_ms;
  if (a->state == APP_STATE_SPEAKING && a->cb.play_end) a->cb.play_end(a->cb.ctx, 1);
  a->connected = 0;
  set_state(a, APP_STATE_IDLE);
  status(a, "Mất kết nối — đang thử lại…");
}

void app_ptt(app_t *a, int pressed, uint32_t now_ms) {
  if (!a->connected) return;
  if (pressed) {
    if (a->state == APP_STATE_IDLE) {
      if (a->cb.replay_reset) a->cb.replay_reset(a->cb.ctx);
      send_text(a, "{\"type\":\"listen\",\"state\":\"start\"}");
      a->listen_started_ms = now_ms;
      set_state(a, APP_STATE_LISTENING);
      status(a, "Đang nghe…");
    } else if (a->state == APP_STATE_SPEAKING) {
      /* Barge-in bán song công: dừng phát TTS rồi nghe ngay. */
      send_text(a, "{\"type\":\"abort\"}");
      if (a->cb.play_end) a->cb.play_end(a->cb.ctx, 1);
      set_state(a, APP_STATE_IDLE);
      app_ptt(a, 1, now_ms);
    }
    /* Đang LISTENING hoặc AWAITING: bỏ qua lần nhấn (giữ trạng thái hiện tại). */
  } else {
    if (a->state == APP_STATE_LISTENING) {
      send_text(a, "{\"type\":\"listen\",\"state\":\"stop\"}");
      a->stop_ms = now_ms;
      set_state(a, APP_STATE_AWAITING);
      status(a, "Đang dịch…");
    }
  }
}

void app_tick(app_t *a, uint32_t now_ms) {
  if (a->state == APP_STATE_LISTENING) {
    if ((uint32_t)(now_ms - a->listen_started_ms) >= AUDIO_MAX_TURN_MS) {
      send_text(a, "{\"type\":\"listen\",\"state\":\"stop\"}");
      a->stop_ms = now_ms;
      set_state(a, APP_STATE_AWAITING);
      status(a, "Đã đủ 30 giây — đang dịch…");
    }
  } else if (a->state == APP_STATE_AWAITING) {
    if ((uint32_t)(now_ms - a->stop_ms) >= APP_AWAIT_TIMEOUT_MS) {
      set_state(a, APP_STATE_IDLE);
      status(a, "Hết thời gian chờ phản hồi");
    }
  }
}

int app_can_stream_audio(const app_t *a) {
  return a->connected && a->state == APP_STATE_LISTENING;
}

static void handle_translation(app_t *a, const char *json) {
  char text[APP_TEXT_MAX];
  char provider[24];
  char model[64];
  int matched = 0;
  text[0] = '\0';
  if (!json_get_string(json, "translatedText", text, sizeof(text))) {
    if (!json_get_string(json, "text", text, sizeof(text))) text[0] = '\0';
  }
  copy_str(a->last_translation, sizeof(a->last_translation), text);
  provider[0] = '\0';
  json_get_string(json, "provider", provider, sizeof(provider));
  model[0] = '\0';
  json_get_string(json, "model", model, sizeof(model));
  json_get_bool(json, "matched", &matched);
  copy_str(a->last_provider, sizeof(a->last_provider), provider);
  copy_str(a->last_model, sizeof(a->last_model), model);
  a->last_matched = matched;
  status(a, matched ? text : "Chưa dịch được (matched:false)");
}

static void handle_tts(app_t *a, const char *json) {
  char state[16];
  char reason[32];
  state[0] = '\0';
  reason[0] = '\0';
  json_get_string(json, "state", state, sizeof(state));
  json_get_string(json, "reason", reason, sizeof(reason));
  if (strcmp(state, "start") == 0) {
    if (a->state == APP_STATE_SPEAKING) {
      if (a->cb.play_end) a->cb.play_end(a->cb.ctx, 1);
    }
    if (a->cb.replay_reset) a->cb.replay_reset(a->cb.ctx);
    if (a->cb.play_start) a->cb.play_start(a->cb.ctx);
    set_state(a, APP_STATE_SPEAKING);
    status(a, "Đang phát bản dịch…");
  } else if (strcmp(state, "stop") == 0) {
    if (a->state != APP_STATE_SPEAKING) return; /* ack của abort khi đã nghe lại, hoặc stop muộn */
    int aborted = 0;
    json_get_bool(json, "aborted", &aborted);
    if (a->cb.play_end) a->cb.play_end(a->cb.ctx, aborted);
    set_state(a, APP_STATE_IDLE);
    if (!aborted) a->turn_count++;
    status(a, "Sẵn sàng — giữ PTT để nói");
  } else if (strcmp(state, "skipped") == 0) {
    if (a->state == APP_STATE_SPEAKING) {
      if (a->cb.play_end) a->cb.play_end(a->cb.ctx, 1);
    }
    if (a->state == APP_STATE_AWAITING || a->state == APP_STATE_SPEAKING) a->turn_count++;
    set_state(a, APP_STATE_IDLE);
    if (strcmp(reason, "unmatched") == 0) status(a, "Không có bản dịch — không phát TTS");
    else if (strcmp(reason, "tts_not_configured") == 0) status(a, "Gateway chưa cấu hình TTS");
    else if (strcmp(reason, "empty_transcript") == 0) status(a, "Không nghe được tiếng nói");
    else status(a, "Bỏ qua TTS");
  }
}

void app_on_text(app_t *a, const char *json, uint32_t now_ms) {
  (void)now_ms;
  char type[24];
  type[0] = '\0';
  if (!json_get_string(json, "type", type, sizeof(type))) return;

  if (strcmp(type, "ready") == 0) return;

  if (strcmp(type, "hello") == 0) {
    a->connected = 1;
    set_state(a, APP_STATE_IDLE);
    status(a, "Sẵn sàng — giữ PTT để nói");
    return;
  }
  if (strcmp(type, "stt") == 0) {
    char text[APP_TEXT_MAX];
    text[0] = '\0';
    json_get_string(json, "text", text, sizeof(text));
    copy_str(a->last_source_text, sizeof(a->last_source_text), text);
    if (a->cb.status) a->cb.status(a->cb.ctx, text[0] ? "Đã nhận lời nói" : "Không nghe rõ");
    return;
  }
  if (strcmp(type, "translation") == 0) {
    handle_translation(a, json);
    return;
  }
  if (strcmp(type, "tts") == 0) {
    handle_tts(a, json);
    return;
  }
  if (strcmp(type, "listen") == 0) {
    return; /* listen started ack */
  }
  if (strcmp(type, "journal") == 0) {
    status(a, "Đã ghi journal (shadow)");
    return;
  }
  if (strcmp(type, "pong") == 0) return;
  if (strcmp(type, "error") == 0) {
    char code[32];
    code[0] = '\0';
    json_get_string(json, "code", code, sizeof(code));
    copy_str(a->last_error, sizeof(a->last_error), code);
    if (strcmp(code, "busy") == 0 && a->state == APP_STATE_LISTENING) {
      set_state(a, APP_STATE_IDLE);
      status(a, "Đang xử lý câu trước — thử lại sau");
      return;
    }
    if (strcmp(code, "rate_limited") == 0) {
      status(a, "Bị giới hạn tần suất — thử lại sau");
      return;
    }
    char line[80];
    snprintf(line, sizeof(line), "Lỗi: %s", code[0] ? code : "unknown");
    status(a, line);
  }
}

void app_on_binary(app_t *a, const uint8_t *data, size_t len, uint32_t now_ms) {
  (void)now_ms;
  if (a->state != APP_STATE_SPEAKING) return; /* không phát TTS ngoài phiên tts start..stop */
  if (a->cb.play_pcm && data && len) a->cb.play_pcm(a->cb.ctx, data, len);
}
