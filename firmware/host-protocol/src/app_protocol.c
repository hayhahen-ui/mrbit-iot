#include "app_protocol.h"

#include <stdio.h>
#include <string.h>

#include "config.h"
#include "json_lite.h"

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
           "\"audio_params\":{\"format\":\"pcm16\",\"sample_rate\":%d,\"channels\":1,\"frame_duration\":%d}}",
           a->source, a->target, AUDIO_SAMPLE_RATE, AUDIO_FRAME_MS);
  send_text(a, buf);
}

static void send_listen_start(app_t *a) {
  char buf[256];
  a->turn_seq++;
  snprintf(a->active_turn_id, sizeof(a->active_turn_id), "t%lu", (unsigned long)a->turn_seq);
  snprintf(buf, sizeof(buf),
           "{\"type\":\"listen\",\"state\":\"start\",\"source\":\"%s\",\"target\":\"%s\",\"turn_id\":\"%s\","
           "\"audio_params\":{\"format\":\"pcm16\",\"sample_rate\":%d,\"channels\":1,\"frame_duration\":%d}}",
           a->source, a->target, a->active_turn_id, AUDIO_SAMPLE_RATE, AUDIO_FRAME_MS);
  send_text(a, buf);
}

static void send_listen_stop(app_t *a) {
  char buf[96];
  if (a->active_turn_id[0]) {
    snprintf(buf, sizeof(buf), "{\"type\":\"listen\",\"state\":\"stop\",\"turn_id\":\"%s\"}",
             a->active_turn_id);
  } else {
    snprintf(buf, sizeof(buf), "{\"type\":\"listen\",\"state\":\"stop\"}");
  }
  send_text(a, buf);
}

static void send_abort(app_t *a) {
  char buf[96];
  if (a->active_turn_id[0]) {
    snprintf(buf, sizeof(buf), "{\"type\":\"abort\",\"turn_id\":\"%s\"}", a->active_turn_id);
  } else {
    snprintf(buf, sizeof(buf), "{\"type\":\"abort\"}");
  }
  a->active_turn_id[0] = '\0';
  send_text(a, buf);
}

void app_init(app_t *a, const app_callbacks_t *cb, const char *source, const char *target) {
  memset(a, 0, sizeof(*a));
  if (cb) a->cb = *cb;
  copy_str(a->source, sizeof(a->source), (source && lang_ok(source)) ? source : MRBIT_DEFAULT_SOURCE);
  copy_str(a->target, sizeof(a->target), (target && lang_ok(target)) ? target : MRBIT_DEFAULT_TARGET);
  if (strcmp(a->source, a->target) == 0) {
    copy_str(a->target, sizeof(a->target), strcmp(a->source, "vi") == 0 ? "en" : "vi");
  }
  a->max_turn_ms = AUDIO_MAX_TURN_MS;
  a->state = APP_STATE_IDLE;
}

void app_set_languages(app_t *a, const char *source, const char *target) {
  const char *next_src = (source && lang_ok(source)) ? source : a->source;
  const char *next_dst = (target && lang_ok(target)) ? target : a->target;
  if (strcmp(next_src, next_dst) == 0) return;
  copy_str(a->source, sizeof(a->source), next_src);
  copy_str(a->target, sizeof(a->target), next_dst);
}

void app_on_ws_open(app_t *a, uint32_t now_ms) {
  (void)now_ms;
  a->connected = 0;
  a->active_turn_id[0] = '\0';
  send_hello(a);
  status(a, "Đang bắt tay…");
}

void app_on_ws_close(app_t *a, uint32_t now_ms) {
  (void)now_ms;
  if (a->state == APP_STATE_SPEAKING && a->cb.play_end) a->cb.play_end(a->cb.ctx, 1);
  a->connected = 0;
  a->active_turn_id[0] = '\0';
  set_state(a, APP_STATE_IDLE);
  status(a, "Mất kết nối — đang thử lại…");
}

void app_ptt(app_t *a, int pressed, uint32_t now_ms) {
  if (!a->connected) return;
  if (pressed) {
    if (a->state == APP_STATE_IDLE) {
      if (a->cb.replay_reset) a->cb.replay_reset(a->cb.ctx);
      send_listen_start(a);
      a->listen_started_ms = now_ms;
      set_state(a, APP_STATE_LISTENING);
      status(a, "Đang nghe…");
    } else if (a->state == APP_STATE_SPEAKING) {
      /* Barge-in bán song công: dừng phát TTS rồi nghe ngay. */
      send_abort(a);
      if (a->cb.play_end) a->cb.play_end(a->cb.ctx, 1);
      set_state(a, APP_STATE_IDLE);
      app_ptt(a, 1, now_ms);
    }
    /* Đang LISTENING hoặc AWAITING: bỏ qua lần nhấn (giữ trạng thái hiện tại). */
  } else {
    if (a->state == APP_STATE_LISTENING) {
      send_listen_stop(a);
      a->stop_ms = now_ms;
      set_state(a, APP_STATE_AWAITING);
      status(a, "Đang dịch…");
    }
  }
}

void app_tick(app_t *a, uint32_t now_ms) {
  if (a->state == APP_STATE_LISTENING) {
    const uint32_t limit_ms = a->max_turn_ms ? a->max_turn_ms : AUDIO_MAX_TURN_MS;
    if ((uint32_t)(now_ms - a->listen_started_ms) >= limit_ms) {
      send_listen_stop(a);
      a->stop_ms = now_ms;
      set_state(a, APP_STATE_AWAITING);
      status(a, "Đã đủ thời lượng lượt — đang dịch…");
    }
  } else if (a->state == APP_STATE_AWAITING) {
    if ((uint32_t)(now_ms - a->stop_ms) >= APP_AWAIT_TIMEOUT_MS) {
      send_abort(a);
      set_state(a, APP_STATE_IDLE);
      status(a, "Hết thời gian chờ phản hồi");
    }
  }
}

int app_can_stream_audio(const app_t *a) {
  return a->connected && a->state == APP_STATE_LISTENING;
}

static int is_stale_turn(const app_t *a, const char *json) {
  char msg_turn[24];
  msg_turn[0] = '\0';
  if (!json_get_string(json, "turn_id", msg_turn, sizeof(msg_turn))) {
    if (!json_get_string(json, "turnId", msg_turn, sizeof(msg_turn))) {
      return 0;
    }
  }
  if (!msg_turn[0]) return 0;
  if (!a->active_turn_id[0]) return 1;
  return strcmp(msg_turn, a->active_turn_id) != 0;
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
    if (a->state != APP_STATE_AWAITING && a->state != APP_STATE_SPEAKING) return;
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
    a->active_turn_id[0] = '\0';
    set_state(a, APP_STATE_IDLE);
    if (!aborted) a->turn_count++;
    status(a, "Sẵn sàng — giữ PTT để nói");
  } else if (strcmp(state, "skipped") == 0) {
    if (a->state != APP_STATE_AWAITING && a->state != APP_STATE_SPEAKING) return;
    if (a->state == APP_STATE_SPEAKING) {
      if (a->cb.play_end) a->cb.play_end(a->cb.ctx, 1);
    }
    a->turn_count++;
    a->active_turn_id[0] = '\0';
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
    long max_frames = 0;
    if (json_get_int(json, "max_frames", &max_frames) && max_frames > 0) {
      const uint32_t server_ms = (uint32_t)max_frames * AUDIO_FRAME_MS;
      a->max_turn_ms = server_ms < AUDIO_MAX_TURN_MS ? server_ms : AUDIO_MAX_TURN_MS;
    } else {
      a->max_turn_ms = AUDIO_MAX_TURN_MS;
    }
    a->connected = 1;
    set_state(a, APP_STATE_IDLE);
    status(a, "Sẵn sàng — giữ PTT để nói");
    return;
  }
  if (strcmp(type, "journal") == 0) {
    status(a, "Đã ghi journal (shadow)");
    return;
  }
  if (strcmp(type, "shadow") == 0 || strcmp(type, "pong") == 0 || strcmp(type, "listen") == 0) {
    return;
  }

  if (is_stale_turn(a, json)) {
    return;
  }

  if (strcmp(type, "stt") == 0) {
    if (a->state != APP_STATE_AWAITING && a->state != APP_STATE_SPEAKING) return;
    char text[APP_TEXT_MAX];
    text[0] = '\0';
    json_get_string(json, "text", text, sizeof(text));
    copy_str(a->last_source_text, sizeof(a->last_source_text), text);
    if (a->cb.status) a->cb.status(a->cb.ctx, text[0] ? "Đã nhận lời nói" : "Không nghe rõ");
    return;
  }
  if (strcmp(type, "translation") == 0) {
    if (a->state != APP_STATE_AWAITING && a->state != APP_STATE_SPEAKING) return;
    handle_translation(a, json);
    return;
  }
  if (strcmp(type, "tts") == 0) {
    handle_tts(a, json);
    return;
  }
  if (strcmp(type, "error") == 0) {
    char code[32];
    code[0] = '\0';
    json_get_string(json, "code", code, sizeof(code));
    copy_str(a->last_error, sizeof(a->last_error), code);
    if (strcmp(code, "busy") == 0 && a->state == APP_STATE_LISTENING) {
      a->active_turn_id[0] = '\0';
      set_state(a, APP_STATE_IDLE);
      status(a, "Đang xử lý câu trước — thử lại sau");
      return;
    }
    if (strcmp(code, "turn_timeout") == 0 || strcmp(code, "asr_quota_exceeded") == 0 ||
        strcmp(code, "asr_failed") == 0 || strcmp(code, "asr_not_configured") == 0 ||
        strcmp(code, "session_turn_limit") == 0 || strcmp(code, "session_renewal_failed") == 0 ||
        strcmp(code, "turn_capacity") == 0) {
      if (a->state == APP_STATE_SPEAKING && a->cb.play_end) a->cb.play_end(a->cb.ctx, 1);
      a->active_turn_id[0] = '\0';
      set_state(a, APP_STATE_IDLE);
    }
    if (strcmp(code, "rate_limited") == 0 || strcmp(code, "asr_quota_exceeded") == 0) {
      status(a, "Bị giới hạn tần suất/quota — thử lại sau");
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
