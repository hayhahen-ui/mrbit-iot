#pragma once
#include <cstdint>
#include <string>
// Thong diep JSON E2E giua firmware va gateway /ws/audio (host-testable, khong phu thuoc Arduino).
// Dong bo schema:
//   hello -> listen.start (+ turn_id, audio_params format/frame_duration)
//   -> binary PCM16 20ms (640B) -> listen.stop / abort
//   <- hello / stt / translation / tts (start | stop | skipped) / journal / shadow / pong / error.

namespace proto {

std::string jsonEscape(const std::string& in);
// Trich gia tri cua key o cap ngoai cung: {"key":"value"}, {"key":true}, {"key":123}.
bool jsonHasKey(const std::string& json, const char* key);
bool jsonGetString(const std::string& json, const char* key, std::string* out);
bool jsonGetBool(const std::string& json, const char* key, bool* out);
bool jsonGetUint(const std::string& json, const char* key, unsigned long* out);

// {"type":"hello","source":"vi","target":"ko",
//  "audio_params":{"format":"pcm16","sample_rate":16000,"channels":1,"frame_duration":20}}
std::string buildHello(const char* source, const char* target);

// {"type":"listen","state":"start","source":"vi","target":"ko","turn_id":"t1",
//  "audio_params":{"format":"pcm16","sample_rate":16000,"channels":1,"frame_duration":20}}
std::string buildListenStart(const char* source, const char* target, const char* turnId = nullptr);

// {"type":"listen","state":"stop","turn_id":"t1"} (bo turn_id neu rong/null)
std::string buildListenStop(const char* turnId = nullptr);

// {"type":"abort","turn_id":"t1"} (bo turn_id neu rong/null)
std::string buildAbort(const char* turnId = nullptr);

// {"type":"ping"}
std::string buildPing();

enum class MsgKind : uint8_t {
  Invalid = 0,
  Hello,
  Stt,
  Translation,
  Tts,
  Journal,
  Shadow,
  Pong,
  Error,
  LegacyResult
};

struct ServerMsg {
  MsgKind kind = MsgKind::Invalid;
  bool ok = false;
  bool matched = false;
  bool aborted = false;
  unsigned long maxFrames = 0;
  unsigned long turnTimeoutMs = 0;
  std::string sessionId;
  std::string turnId;
  std::string sourceLang;
  std::string destLang;
  std::string transcript;
  std::string translated;
  std::string ttsState;   // "start" | "stop" | "skipped"
  std::string reason;     // empty_transcript | unmatched | tts_not_configured | tts_failed
  std::string provider;
  std::string model;
  std::string error;      // error.code hoac error.error
};

// Phan tich moi ban tin JSON server gui tren /ws/audio.
bool parseServerMessage(const std::string& json, ServerMsg* out);

struct Result {
  bool ok = false;
  std::string error;
  std::string sourceLang;
  std::string destLang;
  std::string transcript;
  std::string translated;
  std::string turnId;
  std::string ttsState;
  std::string reason;
  bool matched = false;
};

// Wrapper tuong thich cho cac bo test parseMessage.
bool parseMessage(const std::string& json, Result* out);


enum class Event { Ignore, Hello, Stt, Translation, Play, Stop, Skip, Error };
// One outstanding PTT turn per connection; validates sequence + turn_id (Devin graft).
class VoiceTurn {
 public:
  std::string hello(const char* partner);
  std::string start(bool reverse, const char* partner);
  std::string stop(unsigned frames);
  std::string abort();
  const std::string& turnId() const { return id; }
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

}  // namespace proto
