#pragma once
#include <string>
// Thong diep JSON giua firmware va gateway (host-testable, khong thuoc Arduino).
// Khop server/src/index.js: start -> binary PCM 20ms -> end -> result (text) + PCM (binary);
// loi tra ve {"type":"error","error":"..."}.

namespace proto {
std::string jsonEscape(const std::string& in);
// Trich gia tri chuoi cua key o cap ngoai cung: {"key":"value"} (ho tro escape co ban).
bool jsonGetString(const std::string& json, const char* key, std::string* out);

// {"type":"start","deviceId":"...","direction":"vi_to_foreign|foreign_to_vi",
//  "targetLang":"ko","audio":{"sampleRate":16000,"channels":1,"format":"pcm16"}}
std::string buildStart(const char* deviceId, const char* direction, const char* targetLang);
// {"type":"end","durationMs":...,"frameCount":...}
std::string buildEnd(unsigned long durationMs, unsigned long frameCount);

struct Result {
  bool ok = false;
  std::string error;
  std::string sourceLang;
  std::string destLang;
  std::string transcript;
  std::string translated;
};

// Tra ve true neu la message hop le (type result hoac error); r.error rong neu ok.
bool parseMessage(const std::string& json, Result* out);
}  // namespace proto
