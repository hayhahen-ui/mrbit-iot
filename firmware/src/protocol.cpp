#include "protocol.h"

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

bool jsonGetString(const std::string& json, const char* key, std::string* out) {
  if (!out || !key) return false;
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
    if (k == key) return readString(json, p, out, nullptr);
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
