#include "protocol.h"
#include "config.h"

#include <climits>
#include <cstdio>
#include <cstring>
#include <set>

namespace proto {
namespace {

constexpr const char* kAudioParamsJson =
    "{\"format\":\"pcm16\",\"sample_rate\":16000,\"channels\":1,\"frame_duration\":20}";

bool isSpace(char c) { return c == ' ' || c == '\t' || c == '\r' || c == '\n'; }

size_t skipSpace(const std::string& s, size_t p) {
  while (p < s.size() && isSpace(s[p])) ++p;
  return p;
}

bool readHexUnit(const std::string& s, size_t& p, unsigned& value) {
  if (p + 4 > s.size()) return false;
  value = 0;
  for (int i = 0; i < 4; ++i) {
    const char h = s[p++];
    value <<= 4;
    if (h >= '0' && h <= '9') value |= h - '0';
    else if (h >= 'a' && h <= 'f') value |= h - 'a' + 10;
    else if (h >= 'A' && h <= 'F') value |= h - 'A' + 10;
    else return false;
  }
  return true;
}

// Doc chuoi JSON bat dau tu vi tri `p` dang tro vao dau '"'.
bool readString(const std::string& s, size_t p, std::string* out, size_t* end) {
  if (p >= s.size() || s[p] != '"') return false;
  ++p;
  std::string r;
  while (p < s.size()) {
    const char c = s[p++];
    if (c == '"') {
      out->swap(r);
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
          unsigned cp = 0;
          if (!readHexUnit(s, p, cp)) return false;
          if (cp >= 0xd800 && cp <= 0xdbff) {
            if (s.compare(p, 2, "\\u") != 0) return false;
            p += 2;
            unsigned low = 0;
            if (!readHexUnit(s, p, low) || low < 0xdc00 || low > 0xdfff) return false;
            cp = 0x10000 + ((cp - 0xd800) << 10) + low - 0xdc00;
          } else if (cp >= 0xdc00 && cp <= 0xdfff) {
            return false;
          }
          if (cp == 0) return false;
          if (cp < 0x80) {
            r.push_back(static_cast<char>(cp));
          } else if (cp < 0x800) {
            r.push_back(static_cast<char>(0xC0 | (cp >> 6)));
            r.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
          } else if (cp < 0x10000) {
            r.push_back(static_cast<char>(0xE0 | (cp >> 12)));
            r.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
            r.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
          } else {
            r.push_back(static_cast<char>(0xF0 | (cp >> 18)));
            r.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
            r.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
            r.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
          }
          break;
        }
        default: return false;
      }
    } else if (static_cast<unsigned char>(c) < 0x20) {
      return false;
    } else if (static_cast<unsigned char>(c) >= 0x80) {
      const unsigned lead = static_cast<unsigned char>(c);
      if (lead < 0xc2 || lead > 0xf4) return false;
      const size_t count = lead < 0xe0 ? 1 : lead < 0xf0 ? 2 : 3;
      if (p + count > s.size()) return false;
      const unsigned second = static_cast<unsigned char>(s[p]);
      if ((lead == 0xe0 && second < 0xa0) || (lead == 0xed && second > 0x9f) ||
          (lead == 0xf0 && second < 0x90) || (lead == 0xf4 && second > 0x8f)) return false;
      r.push_back(c);
      for (size_t i = 0; i < count; ++i) {
        if ((static_cast<unsigned char>(s[p]) & 0xc0) != 0x80) return false;
        r.push_back(s[p++]);
      }
    } else {
      r.push_back(c);
    }
  }
  return false;
}

bool readNumber(const std::string& s, size_t& p) {
  auto digits = [&]() {
    const size_t first = p;
    while (p < s.size() && s[p] >= '0' && s[p] <= '9') ++p;
    return p > first;
  };
  if (s[p] == '-') ++p;
  if (p < s.size() && s[p] == '0') ++p;
  else if (!digits()) return false;
  if (p < s.size() && s[p] == '.') {
    ++p;
    if (!digits()) return false;
  }
  if (p < s.size() && (s[p] == 'e' || s[p] == 'E')) {
    ++p;
    if (p < s.size() && (s[p] == '+' || s[p] == '-')) ++p;
    if (!digits()) return false;
  }
  return true;
}

// Keep nesting and duplicate-key storage bounded on the device. Only capture
// offsets for a direct member of the root object, after decoding key escapes.
struct Field {
  const char* key;
  size_t begin = std::string::npos;
  size_t end = 0;
};

bool readValue(const std::string& s, size_t& p, unsigned depth, Field& field) {
  if (p >= s.size() || depth > 10) return false;
  const char first = s[p];
  if (first == '"') {
    std::string value;
    return readString(s, p, &value, &p);
  }
  if (first != '{' && first != '[') {
    if (first == '-' || (first >= '0' && first <= '9')) return readNumber(s, p);
    for (const char* literal : {"true", "false", "null"}) {
      const size_t length = std::strlen(literal);
      if (s.compare(p, length, literal) == 0) {
        p += length;
        return true;
      }
    }
    return false;
  }

  const bool object = first == '{';
  const char close = object ? '}' : ']';
  p = skipSpace(s, p + 1);
  if (p < s.size() && s[p] == close) {
    ++p;
    return true;
  }
  std::set<std::string> keys;
  while (p < s.size()) {
    bool capture = false;
    if (object) {
      std::string key;
      if (!readString(s, p, &key, &p) || keys.size() >= 128 || !keys.insert(key).second) return false;
      capture = depth == 0 && key == field.key;
      p = skipSpace(s, p);
      if (p == s.size() || s[p] != ':') return false;
      p = skipSpace(s, p + 1);
    }
    const size_t start = p;
    if (!readValue(s, p, depth + 1, field)) return false;
    if (capture) {
      field.begin = start;
      field.end = p;
    }
    p = skipSpace(s, p);
    if (p == s.size()) return false;
    if (s[p] == close) {
      ++p;
      return true;
    }
    if (s[p] != ',') return false;
    p = skipSpace(s, p + 1);
  }
  return false;
}

bool findTopLevelValue(const std::string& json, const char* key, size_t* valuePos,
                       size_t* valueEnd = nullptr) {
  size_t p = skipSpace(json, 0);
  if (p == json.size() || json[p] != '{') return false;
  Field field{key};
  if (!readValue(json, p, 0, field) || skipSpace(json, p) != json.size() ||
      field.begin == std::string::npos) return false;
  *valuePos = field.begin;
  if (valueEnd) *valueEnd = field.end;
  return true;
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
      default:
        if (static_cast<unsigned char>(c) >= 0x20) out.push_back(c);
        break;
    }
  }
  return out;
}

bool jsonHasKey(const std::string& json, const char* key) {
  if (!key) return false;
  size_t pos = 0;
  return findTopLevelValue(json, key, &pos);
}

bool jsonGetString(const std::string& json, const char* key, std::string* out) {
  if (!out || !key) return false;
  size_t pos = 0;
  if (!findTopLevelValue(json, key, &pos)) return false;
  return readString(json, pos, out, nullptr);
}

bool jsonGetBool(const std::string& json, const char* key, bool* out) {
  if (!out || !key) return false;
  size_t pos = 0;
  if (!findTopLevelValue(json, key, &pos)) return false;
  if (json.compare(pos, 4, "true") == 0) {
    const size_t after = pos + 4;
    if (after >= json.size() || json[after] == ',' || json[after] == '}' || isSpace(json[after])) {
      *out = true;
      return true;
    }
  }
  if (json.compare(pos, 5, "false") == 0) {
    const size_t after = pos + 5;
    if (after >= json.size() || json[after] == ',' || json[after] == '}' || isSpace(json[after])) {
      *out = false;
      return true;
    }
  }
  return false;
}

bool jsonGetUint(const std::string& json, const char* key, unsigned long* out) {
  if (!out || !key) return false;
  size_t pos = 0;
  if (!findTopLevelValue(json, key, &pos)) return false;
  if (pos >= json.size() || json[pos] < '0' || json[pos] > '9') return false;
  unsigned long val = 0;
  while (pos < json.size() && json[pos] >= '0' && json[pos] <= '9') {
    const unsigned digit = static_cast<unsigned>(json[pos] - '0');
    if (val > (ULONG_MAX - digit) / 10UL) return false;
    val = val * 10UL + digit;
    ++pos;
  }
  if (pos < json.size() && json[pos] != ',' && json[pos] != '}' && !isSpace(json[pos])) {
    return false;
  }
  *out = val;
  return true;
}

std::string buildHello(const char* source, const char* target) {
  std::string s = "{\"type\":\"hello\",\"source\":\"";
  s += jsonEscape(source && source[0] ? source : "vi");
  s += "\",\"target\":\"";
  s += jsonEscape(target && target[0] ? target : "ko");
  s += "\",\"audio_params\":";
  s += kAudioParamsJson;
  s += "}";
  return s;
}

std::string buildListenStart(const char* source, const char* target, const char* turnId) {
  std::string s = "{\"type\":\"listen\",\"state\":\"start\",\"source\":\"";
  s += jsonEscape(source && source[0] ? source : "vi");
  s += "\",\"target\":\"";
  s += jsonEscape(target && target[0] ? target : "ko");
  s += "\"";
  if (turnId && turnId[0]) {
    s += ",\"turn_id\":\"";
    s += jsonEscape(turnId);
    s += "\"";
  }
  s += ",\"audio_params\":";
  s += kAudioParamsJson;
  s += "}";
  return s;
}

std::string buildListenStop(const char* turnId) {
  if (turnId && turnId[0]) {
    std::string s = "{\"type\":\"listen\",\"state\":\"stop\",\"turn_id\":\"";
    s += jsonEscape(turnId);
    s += "\"}";
    return s;
  }
  return "{\"type\":\"listen\",\"state\":\"stop\"}";
}

std::string buildAbort(const char* turnId) {
  if (turnId && turnId[0]) {
    std::string s = "{\"type\":\"abort\",\"turn_id\":\"";
    s += jsonEscape(turnId);
    s += "\"}";
    return s;
  }
  return "{\"type\":\"abort\"}";
}

std::string buildPing() {
  return "{\"type\":\"ping\"}";
}

bool parseServerMessage(const std::string& json, ServerMsg* out) {
  if (!out) return false;
  *out = ServerMsg{};

  std::string type;
  if (!jsonGetString(json, "type", &type)) {
    const size_t first = skipSpace(json, 0);
    if (first < json.size() && json[first] == '{') {
      size_t p = first;
      Field dummy{""};
      out->error = (!readValue(json, p, 0, dummy) || skipSpace(json, p) != json.size())
          ? "invalid_json"
          : "missing_type";
    } else {
      out->error = "missing_type";
    }
    return false;
  }

  jsonGetString(json, "session_id", &out->sessionId);
  if (!jsonGetString(json, "turn_id", &out->turnId)) {
    jsonGetString(json, "turnId", &out->turnId);
  }

  if (type == "hello") {
    out->kind = MsgKind::Hello;
    out->ok = true;
    jsonGetString(json, "source", &out->sourceLang);
    jsonGetString(json, "target", &out->destLang);
    jsonGetUint(json, "max_frames", &out->maxFrames);
    jsonGetUint(json, "turn_timeout_ms", &out->turnTimeoutMs);
    return true;
  }

  if (type == "stt") {
    out->kind = MsgKind::Stt;
    out->ok = true;
    jsonGetString(json, "source", &out->sourceLang);
    jsonGetString(json, "text", &out->transcript);
    return true;
  }

  if (type == "translation") {
    out->kind = MsgKind::Translation;
    out->ok = true;
    jsonGetString(json, "source", &out->sourceLang);
    jsonGetString(json, "target", &out->destLang);
    if (!jsonGetString(json, "translatedText", &out->translated)) {
      jsonGetString(json, "text", &out->translated);
    }
    jsonGetBool(json, "matched", &out->matched);
    jsonGetString(json, "provider", &out->provider);
    jsonGetString(json, "model", &out->model);
    return true;
  }

  if (type == "tts") {
    if (!jsonGetString(json, "state", &out->ttsState) ||
        (out->ttsState != "start" && out->ttsState != "stop" && out->ttsState != "skipped")) {
      out->error = "invalid_tts_state";
      return false;
    }
    out->kind = MsgKind::Tts;
    out->ok = true;
    jsonGetString(json, "target", &out->destLang);
    jsonGetString(json, "reason", &out->reason);
    jsonGetBool(json, "aborted", &out->aborted);
    return true;
  }

  if (type == "journal") {
    out->kind = MsgKind::Journal;
    out->ok = true;
    return true;
  }

  if (type == "shadow") {
    out->kind = MsgKind::Shadow;
    out->ok = true;
    return true;
  }

  if (type == "pong") {
    out->kind = MsgKind::Pong;
    out->ok = true;
    return true;
  }

  if (type == "error") {
    out->kind = MsgKind::Error;
    out->ok = false;
    if (!jsonGetString(json, "code", &out->error) || out->error.empty()) {
      if (!jsonGetString(json, "error", &out->error) || out->error.empty()) {
        out->error = "gateway_error";
      }
    }
    return true;
  }

  if (type == "result") {
    out->kind = MsgKind::LegacyResult;
    jsonGetString(json, "sourceLang", &out->sourceLang);
    jsonGetString(json, "destLang", &out->destLang);
    if (!jsonGetString(json, "transcript", &out->transcript) ||
        !jsonGetString(json, "translated", &out->translated)) {
      out->error = "malformed_result";
      return false;
    }
    out->matched = !out->translated.empty();
    out->ok = true;
    return true;
  }

  out->error = "unsupported_type";
  return false;
}

bool parseMessage(const std::string& json, Result* out) {
  if (!out) return false;
  *out = Result{};
  ServerMsg msg;
  if (!parseServerMessage(json, &msg)) {
    out->error = msg.error;
    return false;
  }
  out->ok = msg.ok;
  out->error = msg.error;
  out->sourceLang = msg.sourceLang;
  out->destLang = msg.destLang;
  out->transcript = msg.transcript;
  out->translated = msg.translated;
  out->turnId = msg.turnId;
  out->ttsState = msg.ttsState;
  out->reason = msg.reason;
  out->matched = msg.matched;
  return true;
}

}  // namespace proto

namespace proto {
namespace {
bool compatibleAudio(const std::string& json) {
  size_t begin = 0, end = 0;
  if (!findTopLevelValue(json, "audio_params", &begin, &end) || json[begin] != '{') return false;
  const std::string params = json.substr(begin, end - begin);
  std::string format;
  unsigned long rate = 0, channels = 0, frameMs = 0;
  return jsonGetString(params, "format", &format) && format == "pcm16" &&
         jsonGetUint(params, "sample_rate", &rate) && rate == 16000 &&
         jsonGetUint(params, "channels", &channels) && channels == 1 &&
         jsonGetUint(params, "frame_duration", &frameMs) && frameMs == 20;
}
unsigned numField(const std::string& json, const char* key) {
  unsigned long v = 0;
  return jsonGetUint(json, key, &v) && v <= UINT_MAX ? static_cast<unsigned>(v) : 0;
}
}  // namespace

std::string VoiceTurn::hello(const char* partner) {
  phase = Phase::Hello; id.clear(); maxFrames = 0; target = partner ? partner : "";
  return "{\"type\":\"hello\",\"version\":6,\"source\":\"vi\",\"target\":\"" + jsonEscape(target) +
      "\",\"audio_params\":{\"format\":\"pcm16\",\"sample_rate\":16000,\"channels\":1,\"frame_duration\":20}}";
}
std::string VoiceTurn::start(bool reverse, const char* partner) {
  if (phase != Phase::Ready) return {};
  source = reverse ? partner : "vi";
  target = reverse ? "vi" : partner;
  id = std::to_string(++sequence);
  phase = Phase::Listening;
  return buildListenStart(source.c_str(), target.c_str(), id.c_str());
}
std::string VoiceTurn::stop(unsigned frames) {
  if (phase != Phase::Listening || frames > maxFrames) return {};
  phase = Phase::Stt;
  return "{\"type\":\"listen\",\"state\":\"stop\",\"turn_id\":\"" + id +
      "\",\"frame_count\":" + std::to_string(frames) + "}";
}
std::string VoiceTurn::abort() {
  if (!maxFrames || id.empty()) return {};
  phase = Phase::Ready;
  return buildAbort(id.empty() ? nullptr : id.c_str());
}
Event VoiceTurn::receive(const std::string& json) {
  std::string type, state, turn, lang;
  if (!jsonGetString(json, "type", &type)) return Event::Ignore;
  if (type == "hello" && phase == Phase::Hello) {
    if (numField(json, "version") != 6 || !compatibleAudio(json) ||
        !jsonGetString(json, "source", &lang) || lang != "vi" ||
        !jsonGetString(json, "target", &lang) || lang != target) {
      error = "incompatible_hello"; return Event::Error;
    }
    maxFrames = numField(json, "max_frames");
    deadlineMs = numField(json, "turn_timeout_ms");
    // The gateway allows 60 s of 20 ms PCM. The processing clock starts at stop.
    if (!maxFrames || maxFrames > cfg::kGatewayMaxFrames || !deadlineMs || deadlineMs > cfg::kMaxTurnTimeoutMs) {
      maxFrames = 0; error = "invalid_limits"; return Event::Error;
    }
    phase = Phase::Ready; return Event::Hello;
  }
  if (type == "journal" || type == "shadow" || type == "pong") return Event::Ignore;
  jsonGetString(json, "turn_id", &turn);
  if (phase == Phase::Hello || turn != id || phase == Phase::Ready) return Event::Ignore;
  if (type == "error") {
    if (!jsonGetString(json, "code", &error)) error = "gateway_error";
    phase = Phase::Ready; return Event::Error;
  }
  if (turn.empty()) return Event::Ignore;
  if (type == "stt" && phase == Phase::Stt && jsonGetString(json, "source", &lang) &&
      lang == source && jsonGetString(json, "text", &text)) {
    phase = text.empty() ? Phase::Tts : Phase::Translation; return Event::Stt;
  }
  if (type == "translation" && phase == Phase::Translation &&
      jsonGetString(json, "source", &lang) && lang == source &&
      jsonGetString(json, "target", &lang) && lang == target && jsonGetString(json, "text", &text)) {
    phase = Phase::Tts; return Event::Translation;
  }
  if (type == "tts" && jsonGetString(json, "state", &state)) {
    if (state == "start" && phase == Phase::Tts && !text.empty() && compatibleAudio(json) &&
        jsonGetString(json, "target", &lang) && lang == target) {
      phase = Phase::Playing; return Event::Play;
    }
    if (state == "stop" && phase == Phase::Playing) {
      bool aborted = false;
      if (jsonGetBool(json, "aborted", &aborted) && aborted) {
        error = "tts_aborted";
        phase = Phase::Ready;
        return Event::Error;
      }
      phase = Phase::Ready;
      return Event::Stop;
    }
    if (state == "skipped" && phase == Phase::Tts && jsonGetString(json, "reason", &error)) {
      phase = Phase::Ready; return Event::Skip;
    }
  }
  error = "unexpected_sequence"; return Event::Error;
}
}  // namespace proto
