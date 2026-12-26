#include "protocol.h"
#include "pcm_proc.h"

#include <cstdio>

namespace proto {
namespace {

bool isSpace(char c) { return c == ' ' || c == '\t' || c == '\r' || c == '\n'; }

size_t skipSpace(const std::string& s, size_t p) {
  while (p < s.size() && isSpace(s[p])) ++p;
  return p;
}

// Doc chuoi JSON bat dau tu vi tri `p` dang tro vao dau '"'.
bool readString(const std::string& s, size_t p, std::string* out, size_t* end) {
  if (p >= s.size() || s[p] != '"') return false;
  ++p;
  std::string r;
  while (p < s.size()) {
    const char c = s[p++];
    if (c == '"') {
      *out = r;
      if (end) *end = p;
      return true;
    }
    if (c == '\\') {
      if (p >= s.size()) return false;
      const char e = s[p++];
      switch (e) {
        case '"': r.push_back('"'); break;
        case '\\': r.push_back('\\'); break;
        case '/': r.push_back('/'); break;
        case 'b': r.push_back('\b'); break;
        case 'f': r.push_back('\f'); break;
        case 'n': r.push_back('\n'); break;
        case 'r': r.push_back('\r'); break;
        case 't': r.push_back('\t'); break;
        case 'u': {
          if (p + 4 > s.size()) return false;
          unsigned cp = 0;
          for (int i = 0; i < 4; ++i) {
            const char h = s[p++];
            cp <<= 4;
            if (h >= '0' && h <= '9') cp |= static_cast<unsigned>(h - '0');
            else if (h >= 'a' && h <= 'f') cp |= static_cast<unsigned>(h - 'a' + 10);
            else if (h >= 'A' && h <= 'F') cp |= static_cast<unsigned>(h - 'A' + 10);
            else return false;
          }
          if (cp < 0x80) {
            r.push_back(static_cast<char>(cp));
          } else if (cp < 0x800) {
            r.push_back(static_cast<char>(0xC0 | (cp >> 6)));
            r.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
          } else {
            r.push_back(static_cast<char>(0xE0 | (cp >> 12)));
            r.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
            r.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
          }
          break;
        }
        default: return false;
      }
    } else if (static_cast<unsigned char>(c) < 0x20) {
      return false;
    } else {
      r.push_back(c);
    }
  }
  return false;
}

}  // namespace

std::string jsonEscape(const std::string& in) {
  std::string out;
  out.reserve(in.size() + 8);
  for (char c : in) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default: out.push_back(c); break;
    }
  }
  return out;
}

static bool findField(const std::string& json, const char* key, size_t* position) {
  if (!key) return false;
  // Chi doc key o cap ngoai cung cua object (bo qua object/mang long nhau).
  size_t p = skipSpace(json, 0);
  if (p >= json.size() || json[p] != '{') return false;
  ++p;
  for (;;) {
    p = skipSpace(json, p);
    if (p >= json.size() || json[p] == '}') return false;
    if (json[p] == ',') {
      ++p;
      continue;
    }
    std::string k;
    size_t end = 0;
    if (!readString(json, p, &k, &end)) return false;
    p = skipSpace(json, end);
    if (p >= json.size() || json[p] != ':') return false;
    p = skipSpace(json, p + 1);
    if (p >= json.size()) return false;
    if (k == key) { *position = p; return true; }
    if (json[p] == '"') {
      std::string skip;
      if (!readString(json, p, &skip, &end)) return false;
      p = end;
    } else if (json[p] == '{' || json[p] == '[') {
      int depth = 0;
      bool inStr = false;
      while (p < json.size()) {
        const char c = json[p++];
        if (inStr) {
          if (c == '\\') {
            if (p < json.size()) ++p;
          } else if (c == '"') {
            inStr = false;
          }
        } else if (c == '"') {
          inStr = true;
        } else if (c == '{' || c == '[') {
          ++depth;
        } else if (c == '}' || c == ']') {
          if (--depth == 0) break;
        }
      }
      if (depth != 0) return false;
    } else {
      while (p < json.size() && json[p] != ',' && json[p] != '}' && !isSpace(json[p])) ++p;
    }
    p = skipSpace(json, p);
    if (p < json.size() && json[p] == ',') {
      ++p;
      continue;
    }
    return false;
  }
}

bool jsonGetString(const std::string& json, const char* key, std::string* out) {
  size_t p;
  return out && findField(json, key, &p) && readString(json, p, out, nullptr);
}

static unsigned number(const std::string& json, const char* key) {
  size_t p;
  if (!findField(json, key, &p)) return 0;
  unsigned value = 0;
  while (p < json.size() && json[p] >= '0' && json[p] <= '9') {
    if (value > 99999) return 0;
    value = value * 10 + (json[p++] - '0');
  }
  p = skipSpace(json, p);
  return p < json.size() && (json[p] == ',' || json[p] == '}') ? value : 0;
}

static bool compatibleAudio(const std::string& json) {
  size_t start;
  if (!findField(json, "audio_params", &start) || json[start] != '{') return false;
  const auto params = json.substr(start);
  std::string format;
  return jsonGetString(params, "format", &format) && format == "pcm16" &&
         number(params, "sample_rate") == pcm::kSampleRate && number(params, "channels") == 1 &&
         number(params, "frame_duration") == pcm::kFrameMs;
}

std::string VoiceTurn::hello(const char* partner) {
  phase = Phase::Hello;
  id.clear();
  maxFrames = 0;
  target = partner;
  return "{\"type\":\"hello\",\"version\":6,\"source\":\"vi\",\"target\":\"" + jsonEscape(partner) +
      "\",\"audio_params\":{\"format\":\"pcm16\",\"sample_rate\":16000,\"channels\":1,\"frame_duration\":20}}";
}

std::string VoiceTurn::start(bool reverse, const char* partner) {
  if (phase != Phase::Ready) return {};
  source = reverse ? partner : "vi";
  target = reverse ? "vi" : partner;
  id = std::to_string(++sequence);
  phase = Phase::Listening;
  return "{\"type\":\"listen\",\"state\":\"start\",\"turn_id\":\"" + id +
      "\",\"source\":\"" + jsonEscape(source) + "\",\"target\":\"" + jsonEscape(target) + "\"}";
}

std::string VoiceTurn::stop(unsigned frames) {
  if (phase != Phase::Listening || frames > maxFrames) return {};
  phase = Phase::Stt;
  return "{\"type\":\"listen\",\"state\":\"stop\",\"turn_id\":\"" + id +
      "\",\"frame_count\":" + std::to_string(frames) + "}";
}

std::string VoiceTurn::abort() {
  phase = Phase::Ready;
  return "{\"type\":\"abort\",\"turn_id\":\"" + id + "\"}";
}

Event VoiceTurn::receive(const std::string& json) {
  std::string type, state, turn, lang;
  if (!jsonGetString(json, "type", &type)) return Event::Ignore;
  if (type == "hello" && phase == Phase::Hello) {
    if (number(json, "version") != 6 || !compatibleAudio(json) ||
        !jsonGetString(json, "source", &lang) || lang != "vi" ||
        !jsonGetString(json, "target", &lang) || lang != target) {
      error = "incompatible_hello";
      return Event::Error;
    }
    maxFrames = number(json, "max_frames");
    deadlineMs = number(json, "turn_timeout_ms");
    if (!maxFrames || !deadlineMs || deadlineMs >= 30000 || maxFrames > deadlineMs / pcm::kFrameMs) {
      maxFrames = 0;
      error = "invalid_limits";
      return Event::Error;
    }
    phase = Phase::Ready;
    return Event::Hello;
  }
  if (type == "journal" || type == "shadow" || type == "pong") return Event::Ignore;
  jsonGetString(json, "turn_id", &turn);
  if (turn != id || phase == Phase::Ready) return Event::Ignore;
  if (type == "error") {
    if (!jsonGetString(json, "code", &error)) error = "gateway_error";
    phase = Phase::Ready;
    return Event::Error;
  }
  if (turn.empty()) return Event::Ignore;
  if (type == "stt" && phase == Phase::Stt && jsonGetString(json, "source", &lang) &&
      lang == source && jsonGetString(json, "text", &text)) {
    phase = text.empty() ? Phase::Tts : Phase::Translation;
    return Event::Stt;
  }
  if (type == "translation" && phase == Phase::Translation &&
      jsonGetString(json, "source", &lang) && lang == source &&
      jsonGetString(json, "target", &lang) && lang == target && jsonGetString(json, "text", &text)) {
    phase = Phase::Tts;
    return Event::Translation;
  }
  if (type == "tts" && jsonGetString(json, "state", &state)) {
    if (state == "start" && phase == Phase::Tts && !text.empty() && compatibleAudio(json) &&
        jsonGetString(json, "target", &lang) && lang == target) {
      phase = Phase::Playing;
      return Event::Play;
    }
    if (state == "stop" && phase == Phase::Playing) {
      phase = Phase::Ready;
      return Event::Stop;
    }
    if (state == "skipped" && phase == Phase::Tts && jsonGetString(json, "reason", &error)) {
      phase = Phase::Ready;
      return Event::Skip;
    }
  }
  error = "unexpected_sequence";
  return Event::Error;
}

std::string buildStart(const char* deviceId, const char* direction, const char* targetLang) {
  std::string s = "{\"type\":\"start\",\"deviceId\":\"";
  s += jsonEscape(deviceId ? deviceId : "");
  s += "\",\"direction\":\"";
  s += jsonEscape(direction ? direction : "");
  s += "\",\"targetLang\":\"";
  s += jsonEscape(targetLang ? targetLang : "");
  s += "\",\"audio\":{\"sampleRate\":16000,\"channels\":1,\"format\":\"pcm16\",\"frameMs\":20}}";
  return s;
}

std::string buildEnd(unsigned long durationMs, unsigned long frameCount) {
  char buf[96];
  std::snprintf(buf, sizeof(buf), "{\"type\":\"end\",\"durationMs\":%lu,\"frameCount\":%lu}", durationMs,
                frameCount);
  return std::string(buf);
}

bool parseMessage(const std::string& json, Result* out) {
  if (!out) return false;
  *out = Result{};
  std::string type;
  if (!jsonGetString(json, "type", &type)) {
    out->error = "missing_type";
    return false;
  }
  if (type == "error") {
    if (!jsonGetString(json, "error", &out->error) || out->error.empty()) out->error = "gateway_error";
    return true;
  }
  if (type != "result") {
    out->error = "unsupported_type";
    return false;
  }
  jsonGetString(json, "sourceLang", &out->sourceLang);
  jsonGetString(json, "destLang", &out->destLang);
  if (!jsonGetString(json, "transcript", &out->transcript) ||
      !jsonGetString(json, "translated", &out->translated)) {
    out->error = "malformed_result";
    return false;
  }
  out->ok = true;
  return true;
}

}  // namespace proto
