// Host test cho protocol: JSON escape/parse, buildStart/buildEnd, result/error message.
#include <cstdio>
#include <string>

#include "protocol.h"

static int gFail = 0;
#define CHECK(c)                                               \
  do {                                                         \
    if (!(c)) {                                                \
      std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); \
      ++gFail;                                                 \
    }                                                          \
  } while (0)

int main() {
  CHECK(proto::jsonEscape("a\"b\\c\nd\re\tf") == "a\\\"b\\\\c\\nd\\re\\tf");
  CHECK(proto::jsonEscape("tiếng Việt") == "tiếng Việt");

  // buildStart: trung dich lai cac truong.
  const std::string s = proto::buildStart("esp32-001", "vi_to_foreign", "ko");
  std::string v;
  CHECK(proto::jsonGetString(s, "type", &v) && v == "start");
  CHECK(proto::jsonGetString(s, "deviceId", &v) && v == "esp32-001");
  CHECK(proto::jsonGetString(s, "direction", &v) && v == "vi_to_foreign");
  CHECK(proto::jsonGetString(s, "targetLang", &v) && v == "ko");
  CHECK(s.find("\"audio\":{\"sampleRate\":16000,\"channels\":1,\"format\":\"pcm16\",\"frameMs\":20}") !=
        std::string::npos);

  // deviceId co ky tu dac biet -> escape hop le.
  const std::string s2 = proto::buildStart("id\"\\x", "foreign_to_vi", "en");
  CHECK(proto::jsonGetString(s2, "deviceId", &v) && v == "id\"\\x");
  CHECK(proto::jsonGetString(s2, "direction", &v) && v == "foreign_to_vi");
  CHECK(proto::jsonGetString(s2, "targetLang", &v) && v == "en");

  const std::string e = proto::buildEnd(1200, 60);
  CHECK(e == "{\"type\":\"end\",\"durationMs\":1200,\"frameCount\":60}");

  // parseMessage: result tieng Han.
  {
    proto::Result r;
    const std::string j =
        "{\"type\":\"result\",\"sourceLang\":\"vi\",\"destLang\":\"ko\","
        "\"transcript\":\"Xin ch\\u00e0o\",\"translated\":\"\\uc548\\ub155\\ud558\\uc138\\uc694\",\"ms\":12}";
    CHECK(proto::parseMessage(j, &r));
    CHECK(r.ok);
    CHECK(r.error.empty());
    CHECK(r.sourceLang == "vi");
    CHECK(r.destLang == "ko");
    CHECK(r.transcript == "Xin ch\xC3\xA0o");
    CHECK(r.translated == "\xEC\x95\x88\xEB\x85\x95\xED\x95\x98\xEC\x84\xB8\xEC\x9A\x94");
  }
  // parseMessage: result tieng Trung/Nga/Anh.
  {
    proto::Result r;
    CHECK(proto::parseMessage("{\"type\":\"result\",\"sourceLang\":\"ko\",\"destLang\":\"vi\","
                              "\"transcript\":\"hello\",\"translated\":\"xin chao\"}",
                              &r));
    CHECK(r.ok && r.transcript == "hello" && r.translated == "xin chao");
  }
  // parseMessage: error.
  {
    proto::Result r;
    CHECK(proto::parseMessage("{\"type\":\"error\",\"error\":\"no speech\"}", &r));
    CHECK(!r.ok);
    CHECK(r.error == "no speech");
  }
  // parseMessage: error rong -> gateway_error.
  {
    proto::Result r;
    CHECK(proto::parseMessage("{\"type\":\"error\"}", &r));
    CHECK(!r.ok && r.error == "gateway_error");
  }
  // parseMessage: JSON hong / thieu type / type la.
  {
    proto::Result r;
    CHECK(!proto::parseMessage("not json", &r));
    CHECK(!r.ok && r.error == "missing_type");
    CHECK(!proto::parseMessage("{\"type\":\"pong\"}", &r));
    CHECK(!r.ok && r.error == "unsupported_type");
    CHECK(!proto::parseMessage("{\"type\":\"result\",\"transcript\":\"unterminated", &r));
  }
  // parseMessage: null safety.
  CHECK(!proto::parseMessage("{}", nullptr));
  // jsonGetString: gia tri khong phai string -> false.
  CHECK(!proto::jsonGetString("{\"type\":123}", "type", &v));
  // jsonGetString: doi tuong long nhau khong lam sai key ngoai cung.
  CHECK(proto::jsonGetString("{\"a\":{\"b\":\"nested\"},\"b\":\"outer\"}", "b", &v) && v == "outer");

  {
    proto::VoiceTurn turn;
    using proto::Event;
    const std::string ack = R"({"type":"hello","version":6,"source":"vi","target":"ko","max_frames":50,"turn_timeout_ms":29000,"audio_params":)";
    const std::string valid = R"({"format":"pcm16","sample_rate":16000,"channels":1,"frame_duration":20}})";
    const std::string invalid = R"({"format":"pcm16","sample_rate":24000,"channels":1,"frame_duration":20}})";
    turn.hello("ko");
    CHECK(turn.receive(ack + invalid) == Event::Error);
    CHECK(turn.maxFrames == 0);
    CHECK(turn.receive(ack + valid) == Event::Hello);
    CHECK(turn.maxFrames == 50);
    CHECK(!turn.start(false, "ko").empty());
    CHECK(turn.stop(51).empty());
    CHECK(!turn.stop(50).empty());
    CHECK(turn.receive(R"({"type":"error","turn_id":"previous","code":"turn_timeout"})") == Event::Ignore);
    CHECK(turn.receive(R"({"type":"stt","turn_id":"1","source":"vi","text":"xin chào"})") == Event::Stt);
    CHECK(turn.receive(R"({"type":"translation","turn_id":"1","source":"vi","target":"ko","text":"안녕하세요"})") == Event::Translation);
    const std::string play = R"({"type":"tts","state":"start","turn_id":"1","target":"ko","audio_params":)";
    CHECK(turn.receive(play + invalid) == Event::Error);
    turn.abort();
    CHECK(turn.receive(play + valid) == Event::Ignore);
    CHECK(!turn.start(true, "ko").empty());
    CHECK(turn.receive(R"({"type":"error","turn_id":"2","code":"turn_timeout"})") == Event::Error);
    CHECK(turn.error == "turn_timeout");
  }

  if (gFail) {
    std::printf("test_protocol: %d failure(s)\n", gFail);
    return 1;
  }
  std::printf("test_protocol: OK\n");
  return 0;
}
