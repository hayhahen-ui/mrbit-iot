// Host test cho protocol: JSON escape/parse, E2E /ws/audio schema (hello, listen.start/stop, abort, stt, translation, tts, error).
#include <cstdio>
#include <cstring>
#include <string>

#include "protocol.h"
#include "ws_protocol.h"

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

  // buildHello: audio_params khop server/speech.js (format:pcm16, frame_duration:20).
  {
    const std::string h = proto::buildHello("vi", "ko");
    std::string v;
    CHECK(proto::jsonGetString(h, "type", &v) && v == "hello");
    CHECK(proto::jsonGetString(h, "source", &v) && v == "vi");
    CHECK(proto::jsonGetString(h, "target", &v) && v == "ko");
    CHECK(h.find("\"audio_params\":{\"format\":\"pcm16\",\"sample_rate\":16000,\"channels\":1,\"frame_duration\":20}") !=
          std::string::npos);
  }

  // buildListenStart / buildListenStop / buildAbort / buildPing.
  {
    const std::string s = proto::buildListenStart("ko", "vi", "t42");
    std::string v;
    CHECK(proto::jsonGetString(s, "type", &v) && v == "listen");
    CHECK(proto::jsonGetString(s, "state", &v) && v == "start");
    CHECK(proto::jsonGetString(s, "source", &v) && v == "ko");
    CHECK(proto::jsonGetString(s, "target", &v) && v == "vi");
    CHECK(proto::jsonGetString(s, "turn_id", &v) && v == "t42");
    CHECK(s.find("\"format\":\"pcm16\"") != std::string::npos);
    CHECK(s.find("\"frame_duration\":20") != std::string::npos);

    const std::string stop = proto::buildListenStop("t42");
    CHECK(stop == "{\"type\":\"listen\",\"state\":\"stop\",\"turn_id\":\"t42\"}");
    CHECK(proto::buildListenStop() == "{\"type\":\"listen\",\"state\":\"stop\"}");

    const std::string ab = proto::buildAbort("t42");
    CHECK(ab == "{\"type\":\"abort\",\"turn_id\":\"t42\"}");
    CHECK(proto::buildAbort() == "{\"type\":\"abort\"}");
    CHECK(proto::buildPing() == "{\"type\":\"ping\"}");
  }

  // wsproto C-buffer builders khop byte-for-byte voi proto::*.
  {
    char buf[256];
    CHECK(wsproto::buildHelloJson(buf, sizeof(buf), "vi", "ko") > 0);
    CHECK(proto::buildHello("vi", "ko") == buf);
    CHECK(wsproto::buildHelloJson(buf, sizeof(buf), "vi", "vi") == 0);
    CHECK(wsproto::buildHelloJson(buf, sizeof(buf), "vi\r\n", "ko") == 0);

    CHECK(wsproto::buildListenStartJson(buf, sizeof(buf), "vi", "ko", "t1") > 0);
    CHECK(proto::buildListenStart("vi", "ko", "t1") == buf);

    CHECK(wsproto::buildListenStopJson(buf, sizeof(buf), "t1") > 0);
    CHECK(proto::buildListenStop("t1") == buf);

    CHECK(wsproto::buildAbortJson(buf, sizeof(buf), "t1") > 0);
    CHECK(proto::buildAbort("t1") == buf);
  }

  // parseServerMessage: hello ack voi max_frames + turn_timeout_ms.
  {
    proto::ServerMsg m;
    CHECK(proto::parseServerMessage(
        "{\"session_id\":\"s-1\",\"type\":\"hello\",\"version\":5,\"source\":\"vi\",\"target\":\"ko\","
        "\"max_frames\":2750,\"turn_timeout_ms\":25000}",
        &m));
    CHECK(m.ok && m.kind == proto::MsgKind::Hello);
    CHECK(m.sessionId == "s-1");
    CHECK(m.sourceLang == "vi" && m.destLang == "ko");
    CHECK(m.maxFrames == 2750 && m.turnTimeoutMs == 25000);
  }

  // parseServerMessage: stt -> translation -> tts (start, stop, skipped).
  {
    proto::ServerMsg m;
    CHECK(proto::parseServerMessage(
        "{\"session_id\":\"s-1\",\"type\":\"stt\",\"text\":\"Xin ch\\u00e0o\",\"source\":\"vi\",\"turn_id\":\"t7\"}",
        &m));
    CHECK(m.ok && m.kind == proto::MsgKind::Stt);
    CHECK(m.turnId == "t7" && m.transcript == "Xin ch\xC3\xA0o");

    CHECK(proto::parseServerMessage(
        "{\"type\":\"translation\",\"translatedText\":\"\\uc548\\ub155\\ud558\\uc138\\uc694\","
        "\"source\":\"vi\",\"target\":\"ko\",\"matched\":true,\"provider\":\"dictionary\",\"turn_id\":\"t7\"}",
        &m));
    CHECK(m.ok && m.kind == proto::MsgKind::Translation && m.matched);
    CHECK(m.translated == "\xEC\x95\x88\xEB\x85\x95\xED\x95\x98\xEC\x84\xB8\xEC\x9A\x94");
    CHECK(m.provider == "dictionary" && m.turnId == "t7");

    CHECK(proto::parseServerMessage(
        "{\"type\":\"tts\",\"state\":\"start\",\"target\":\"ko\",\"turn_id\":\"t7\"}", &m));
    CHECK(m.ok && m.kind == proto::MsgKind::Tts && m.ttsState == "start");

    CHECK(proto::parseServerMessage(
        "{\"type\":\"tts\",\"state\":\"stop\",\"aborted\":true,\"turn_id\":\"t7\"}", &m));
    CHECK(m.ok && m.kind == proto::MsgKind::Tts && m.ttsState == "stop" && m.aborted);

    CHECK(proto::parseServerMessage(
        "{\"type\":\"tts\",\"state\":\"skipped\",\"reason\":\"unmatched\",\"turn_id\":\"t7\"}", &m));
    CHECK(m.ok && m.kind == proto::MsgKind::Tts && m.ttsState == "skipped" && m.reason == "unmatched");
  }

  // parseServerMessage: error voi truong "code" cua gateway va legacy "error".
  {
    proto::ServerMsg m;
    CHECK(proto::parseServerMessage("{\"type\":\"error\",\"code\":\"turn_timeout\",\"turn_id\":\"t9\"}", &m));
    CHECK(!m.ok && m.kind == proto::MsgKind::Error);
    CHECK(m.error == "turn_timeout" && m.turnId == "t9");

    proto::Result r;
    CHECK(proto::parseMessage("{\"type\":\"error\",\"error\":\"no speech\"}", &r));
    CHECK(!r.ok && r.error == "no speech");
    CHECK(proto::parseMessage("{\"type\":\"error\"}", &r));
    CHECK(!r.ok && r.error == "gateway_error");
  }

  // parseServerMessage: pong, journal, shadow, legacy result.
  {
    proto::ServerMsg m;
    CHECK(proto::parseServerMessage("{\"type\":\"pong\",\"ts\":123}", &m) && m.kind == proto::MsgKind::Pong);
    CHECK(proto::parseServerMessage("{\"type\":\"journal\",\"auto\":true}", &m) && m.kind == proto::MsgKind::Journal);
    CHECK(proto::parseServerMessage("{\"type\":\"shadow\",\"executed\":false}", &m) && m.kind == proto::MsgKind::Shadow);

    proto::Result r;
    CHECK(proto::parseMessage("{\"type\":\"result\",\"sourceLang\":\"ko\",\"destLang\":\"vi\","
                              "\"transcript\":\"hello\",\"translated\":\"xin chao\"}",
                              &r));
    CHECK(r.ok && r.transcript == "hello" && r.translated == "xin chao");
  }

  // JSON hong / thieu type / tts state la / nested objects.
  {
    proto::Result r;
    std::string v;
    bool b = true;
    unsigned long u = 0;
    CHECK(!proto::parseMessage("not json", &r) && r.error == "missing_type");
    CHECK(!proto::parseMessage("{\"type\":\"unknown_xyz\"}", &r) && r.error == "unsupported_type");
    CHECK(!proto::parseMessage("{\"type\":\"tts\",\"state\":\"bogus\"}", &r) && r.error == "invalid_tts_state");
    CHECK(!proto::parseMessage("{}", nullptr));
    CHECK(!proto::jsonGetString("{\"type\":123}", "type", &v));
    CHECK(proto::jsonGetString("{\"a\":{\"b\":\"nested\"},\"b\":\"outer\"}", "b", &v) && v == "outer");
    CHECK(proto::jsonGetBool("{\"ok\":false,\"n\":42}", "ok", &b) && !b);
    CHECK(proto::jsonGetUint("{\"ok\":false,\"n\":42}", "n", &u) && u == 42);
    CHECK(!proto::parseMessage("{\"type\":\"error\"}trailing", &r) && r.error == "invalid_json");
    CHECK(!proto::parseMessage("{\"type\":\"error\",\"type\":\"pong\"}", &r) && r.error == "invalid_json");
    CHECK(!proto::parseMessage("{\"type\":\"error\",}", &r) && r.error == "invalid_json");
    CHECK(!proto::parseMessage("{,\"type\":\"error\"}", &r) && r.error == "invalid_json");
    CHECK(!proto::parseMessage("{\"a\":[{]},\"type\":\"error\"}", &r) && r.error == "invalid_json");
    CHECK(!proto::parseMessage("{\"type\":\"stt\",\"text\":\"a\\u0000b\"}", &r) && r.error == "invalid_json");
    CHECK(proto::jsonHasKey("{\"gwUrl\":123}", "gwUrl") && !proto::jsonGetString("{\"gwUrl\":123}", "gwUrl", &v));
    CHECK(!proto::jsonHasKey("{\"op\":\"provision\"}", "gwUrl"));
  }

  {
    proto::VoiceTurn turn;
    using proto::Event;
    const std::string ack = R"({"type":"hello","version":6,"source":"vi","target":"ko","max_frames":50,"turn_timeout_ms":29000,"audio_params":)";
    const std::string valid = R"({"format":"pcm16","sample_rate":16000,"channels":1,"frame_duration":20}})";
    const std::string invalid = R"({"format":"pcm16","sample_rate":24000,"channels":1,"frame_duration":20}})";
    turn.hello("ko");
    const std::string good = ack + valid;
    proto::ServerMsg msg;
    for (const auto& broken : {good + "junk", good.substr(0, good.size() - 1) + ",}",
                               good.substr(0, good.size() - 1) + R"(,"\u0074ype":"pong"})",
                               ack + R"({"format":"pcm16","format":"bad","sample_rate":16000,"channels":1,"frame_duration":20}})",
                               good.substr(0, good.size() - 1) + R"(,"extra":[1,]})",
                               good.substr(0, good.size() - 1) + R"(,"extra":01})"}) {
      CHECK(!proto::parseServerMessage(broken, &msg));
      CHECK(turn.receive(broken) != Event::Hello && turn.maxFrames == 0);
    }
    CHECK(proto::parseServerMessage(R"({"type":"pong","extra":[-1.5e+2,true,null,{"a":"b"}]})", &msg));
    CHECK(!proto::parseServerMessage(R"({"type":"stt","text":"\ud800"})", &msg));
    CHECK(proto::parseServerMessage(R"({"type":"stt","text":"\ud83d\ude00"})", &msg));
    CHECK(msg.transcript == "\xf0\x9f\x98\x80");
    auto nested = good;
    nested.insert(nested.find("\"audio_params\""), "\"meta\":{");
    CHECK(turn.receive(nested + "}") == Event::Error);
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
    CHECK(!turn.start(false, "ko").empty());
    CHECK(!turn.stop(10).empty());
    CHECK(turn.receive(R"({"type":"stt","turn_id":"3","source":"vi","text":"xin chào"})") == Event::Stt);
    CHECK(turn.receive(R"({"type":"translation","turn_id":"3","source":"vi","target":"ko","text":"안녕하세요"})") == Event::Translation);
    CHECK(turn.receive(R"({"type":"tts","state":"start","turn_id":"3","target":"ko","audio_params":{"format":"pcm16","sample_rate":16000,"channels":1,"frame_duration":20}})") == Event::Play);
    CHECK(turn.receive(R"({"type":"tts","state":"stop","turn_id":"3","aborted":true})") == Event::Error);
    CHECK(turn.error == "tts_aborted");

    // The gateway's capture window and post-stop deadline are independent.
    auto limits = [&](const char* frames, const char* deadline) {
      turn.hello("ko");
      return turn.receive(std::string(R"({"type":"hello","version":6,"source":"vi","target":"ko","max_frames":)") +
                          frames + R"(,"turn_timeout_ms":)" + deadline + R"(,"audio_params":)" + valid);
    };
    CHECK(limits("3000", "25000") == Event::Hello);
    CHECK(turn.maxFrames == 3000 && turn.deadlineMs == 25000);
    CHECK(!turn.start(false, "ko").empty());
    CHECK(turn.stop(3001).empty());
    CHECK(!turn.stop(3000).empty());
    CHECK(limits("3000", "50") == Event::Hello);
    CHECK(limits("3001", "29500") == Event::Error);
    CHECK(limits("0", "25000") == Event::Error);
    CHECK(limits("4294967297", "25000") == Event::Error);
    CHECK(limits("3000", "0") == Event::Error);
    CHECK(limits("3000", "30000") == Event::Error);
    CHECK(turn.maxFrames == 0 && turn.error == "invalid_limits");
  }

  // Aligned gateway limits: max_frames up to 3000 (60s) independent of turn_timeout_ms (<= 29500).
  {
    const std::string ap = R"(,"audio_params":{"format":"pcm16","sample_rate":16000,"channels":1,"frame_duration":20}})";
    auto checkHello = [&](unsigned frames, unsigned timeoutMs, bool expectOk) {
      proto::VoiceTurn t;
      t.hello("ko");
      const std::string msg = std::string(R"({"type":"hello","version":6,"source":"vi","target":"ko","max_frames":)") +
                              std::to_string(frames) + R"(,"turn_timeout_ms":)" + std::to_string(timeoutMs) + ap;
      const proto::Event ev = t.receive(msg);
      if (expectOk) {
        CHECK(ev == proto::Event::Hello && t.maxFrames == frames && t.deadlineMs == timeoutMs);
      } else {
        CHECK(ev == proto::Event::Error && t.maxFrames == 0 && t.error == "invalid_limits");
      }
    };
    checkHello(2750, 25000, true);   // default 55s / 25s
    checkHello(3000, 25000, true);   // ceiling 60s independent of 25s deadline
    checkHello(3000, 29500, true);   // ceiling 60s / ceiling 29.5s
    checkHello(3000, 1000, true);    // short deadline does not reject 60s max_frames
    checkHello(3001, 25000, false);  // exceeds 60s ceiling
    checkHello(0, 25000, false);
    checkHello(2750, 29501, false);  // exceeds 29.5s ceiling
    checkHello(2750, 30000, false);
    checkHello(2750, 0, false);
  }

  if (gFail) {
    std::printf("test_protocol: %d failure(s)\n", gFail);
    return 1;
  }
  std::printf("test_protocol: OK\n");
  return 0;
}
