#pragma once
#include <string>
// Thong diep JSON giua firmware va gateway (host-testable, khong thuoc Arduino).

namespace proto {
enum class Event { Ignore, Hello, Stt, Translation, Play, Stop, Skip, Error };

// Shared by the board and the host wire test. One outstanding PTT turn per connection.
class VoiceTurn {
 public:
  std::string hello(const char* partner);
  std::string start(bool reverse, const char* partner);
  std::string stop(unsigned frames);
  std::string abort();
  Event receive(const std::string& json);
  unsigned maxFrames = 0;
  unsigned deadlineMs = 0;
  std::string text, error;
 private:
  enum class Phase { Hello, Ready, Listening, Stt, Translation, Tts, Playing };
  Phase phase = Phase::Hello;
  unsigned sequence = 0;
  std::string id, source, target;
};

std::string jsonEscape(const std::string& in);
// Trich gia tri chuoi cua key o cap ngoai cung: {"key":"value"} (ho tro escape co ban).
bool jsonGetString(const std::string& json, const char* key, std::string* out);

// Legacy codec for old recordings. Production uses VoiceTurn.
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
