#include <Arduino.h>
#include <LittleFS.h>
#include <Preferences.h>
#include <WiFi.h>
#include <esp_task_wdt.h>
#include <time.h>

#include <cstdio>
#include <cstring>
#include <string>

#include "audio_hal.h"
#include "config.h"
#include "default_gateway_ca.h"
#include "display_es3.h"
#include "fsm.h"
#include "pcm_proc.h"
#include "protocol.h"
#include "ptt.h"
#include "ws_client.h"

#ifdef MRBIT_BOARD_ES3C28P
#include "ota_policy.h"
namespace ota {
bool enroll(const std::string& hex);
bool update(const std::string& args);
}
#endif

// Luong E2E /ws/audio:
//   1. WSS 101 -> gui hello (audio_params format:"pcm16", frame_duration:20) -> nhan hello ack
//   2. PTT -> listen.start (source, target, turn_id) -> stream PCM16 16kHz mono 20ms (640B/frame)
//   3. Nha PTT -> giu tail ~180ms -> xa het DMA + ring + framer + pad frame cuoi -> micEnable(false) -> listen.stop
//   4. Nhan stt -> translation -> tts.start + binary PCM + tts.stop (hoac tts.skipped) -> phat loa.
// Fail-safe: amp OFF khi boot/Idle/loi/timeout; timeout cho ket qua -> gui abort; khong phat lai luot cu.
// Watchdog: task WDT 15s; openConnection_ feed WDT va chia timeout tung chang 6s tranh reboot loop khi Render cold-start.
namespace {

AudioHal& audio = AudioHal::instance();
Fsm fsm;
PttDebouncer pttA;
PttDebouncer pttB;
WssClient wss;
pcm::Framer framer;
DisplayEs3 display;

// Cau hinh provisioning: NVS (namespace "mrbit").
// Khong co API key cloud tren thiet bi; chi WiFi + device token rieng tung may.
struct ProvisionedCfg {
  String ssid, pass, url, deviceId, token;
};
ProvisionedCfg gCfg;
String gLastTranslated;
uint32_t gLastTouchPollMs = 0;
int gTouchZone = -1;
bool gCaOk = false;

void loadProvisionedCfg() {
  gCfg = ProvisionedCfg{};
  gCfg.url = "wss://mrbit-iot.onrender.com/ws/audio";
  Preferences prefs;
  if (prefs.begin("mrbit", true)) {
    if (prefs.isKey("wifi_ssid")) gCfg.ssid = prefs.getString("wifi_ssid", gCfg.ssid);
    if (prefs.isKey("wifi_pass")) gCfg.pass = prefs.getString("wifi_pass", gCfg.pass);
    if (prefs.isKey("gw_url")) gCfg.url = prefs.getString("gw_url", gCfg.url);
    if (prefs.isKey("device_id")) gCfg.deviceId = prefs.getString("device_id", gCfg.deviceId);
    if (prefs.isKey("device_token")) gCfg.token = prefs.getString("device_token", gCfg.token);
    prefs.end();
  }
}

bool isAllowedProvKey(const String& key) {
  return key == "wifi_ssid" || key == "wifi_pass" || key == "gw_url" ||
         key == "device_id" || key == "device_token";
}

bool isValidDeviceIdStr(const char* s, size_t len) {
  if (!s || len < 1 || len > 96) return false;
  if (len == 9 && std::memcmp(s, "CHANGE_ME", 9) == 0) return false;
  for (size_t i = 0; i < len; ++i) {
    const char c = s[i];
    const bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
                    (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '-';
    if (!ok) return false;
  }
  return true;
}

bool isValidTokenStr(const char* s, size_t len) {
  if (!s || len < 8 || len > 256) return false;
  if (len == 9 && std::memcmp(s, "CHANGE_ME", 9) == 0) return false;
  for (size_t i = 0; i < len; ++i) {
    const uint8_t c = static_cast<uint8_t>(s[i]);
    if (c < 0x21 || c > 0x7E || c == ',') return false;
  }
  return true;
}

bool hasNoControlChars(const char* s, size_t len) {
  for (size_t i = 0; i < len; ++i) {
    const uint8_t c = static_cast<uint8_t>(s[i]);
    if (c < 0x20 || c == 0x7F) return false;
  }
  return true;
}

bool isValidGwUrlStr(const char* s, size_t len) {
  if (!s || len == 0 || len > 192 || !hasNoControlChars(s, len)) return false;
  wsproto::WsUrl parsed;
  return wsproto::parseWssUrl(s, parsed);
}

bool isValidProvValue(const String& key, const String& val) {
  if (key == "wifi_ssid") {
    return val.length() >= 1 && val.length() <= 32 && val != "CHANGE_ME" &&
           hasNoControlChars(val.c_str(), val.length());
  }
  if (key == "wifi_pass") {
    return (val.length() == 0 || (val.length() >= 8 && val.length() <= 63)) &&
           val != "CHANGE_ME" && hasNoControlChars(val.c_str(), val.length());
  }
  if (key == "device_id") return isValidDeviceIdStr(val.c_str(), val.length());
  if (key == "device_token") return isValidTokenStr(val.c_str(), val.length());
  if (key == "gw_url") return isValidGwUrlStr(val.c_str(), val.length());
  return false;
}

// Provisioning qua serial vat ly: ho tro ca "prov_set <key>=<value>" + "prov_status" + "prov_reboot"
// va giao thuc JSON cua firmware/provision.py & Web Serial ("MRBIT?" -> {"op":"provision",...}).
// Tuyet doi KHONG in wifi_pass / device_token ra serial log.
void pollSerialProvisioning() {
  static String line;
  static bool overflow = false;
  while (Serial.available() > 0) {
    const char c = static_cast<char>(Serial.read());
    if (c == '\n' || c == '\r') {
      if (overflow) {
        overflow = false;
        line = "";
        Serial.println("MRBIT INVALID");
        continue;
      }
      line.trim();
      if (line == "MRBIT WEB?") {
        Serial.println("MRBIT ES3C28P WEB READY");
      } else if (line == "MRBIT?") {
        Serial.println("MRBIT ES3C28P READY");
      } else if (line.startsWith("{")) {
        const std::string raw(line.c_str(), line.length());
        std::string op, dev, ssid, pass, tok, gwUrl;
        const bool gwKeyPresent = proto::jsonHasKey(raw, "gwUrl");
        const bool gwUrlStr = gwKeyPresent && proto::jsonGetString(raw, "gwUrl", &gwUrl);
        const bool gwUrlOk = !gwKeyPresent || (gwUrlStr && (gwUrl.empty() || isValidGwUrlStr(gwUrl.c_str(), gwUrl.size())));
        if (proto::jsonGetString(raw, "op", &op) && op == "provision" &&
            proto::jsonGetString(raw, "deviceId", &dev) && isValidDeviceIdStr(dev.c_str(), dev.size()) &&
            proto::jsonGetString(raw, "ssid", &ssid) && !ssid.empty() && ssid.size() <= 32 &&
            ssid != "CHANGE_ME" && hasNoControlChars(ssid.c_str(), ssid.size()) &&
            proto::jsonGetString(raw, "password", &pass) &&
            (pass.empty() || (pass.size() >= 8 && pass.size() <= 63)) &&
            pass != "CHANGE_ME" && hasNoControlChars(pass.c_str(), pass.size()) &&
            proto::jsonGetString(raw, "token", &tok) && isValidTokenStr(tok.c_str(), tok.size()) &&
            gwUrlOk) {
          Preferences prefs;
          if (prefs.begin("mrbit", false)) {
            prefs.putString("device_id", dev.c_str());
            prefs.putString("wifi_ssid", ssid.c_str());
            prefs.putString("wifi_pass", pass.c_str());
            prefs.putString("device_token", tok.c_str());
            if (gwKeyPresent && !gwUrl.empty()) {
              prefs.putString("gw_url", gwUrl.c_str());
            }
            const bool saved = prefs.getString("device_id") == dev.c_str() &&
                prefs.getString("wifi_ssid") == ssid.c_str() && prefs.isKey("wifi_pass") &&
                prefs.getString("wifi_pass") == pass.c_str() &&
                prefs.getString("device_token") == tok.c_str() &&
                (gwUrl.empty() || prefs.getString("gw_url") == gwUrl.c_str());
            prefs.end();
            Serial.println(saved ? "MRBIT SAVED" : "MRBIT INVALID");
          } else {
            Serial.println("MRBIT INVALID");
          }
        } else {
          Serial.println("MRBIT INVALID");
        }
      } else if (line.startsWith("prov_set ")) {
        const String kv = line.substring(9);
        const int eq = kv.indexOf('=');
        if (eq > 0) {
          const String key = kv.substring(0, eq);
          const String val = kv.substring(eq + 1);
          if (!isAllowedProvKey(key) || !isValidProvValue(key, val)) {
            Serial.printf("[prov] invalid %s\n", isAllowedProvKey(key) ? key.c_str() : "key");
          } else {
            Preferences prefs;
            if (prefs.begin("mrbit", false)) {
              prefs.putString(key.c_str(), val.c_str());
              const bool saved = prefs.isKey(key.c_str()) && prefs.getString(key.c_str()) == val;
              prefs.end();
              if (!saved) Serial.println("MRBIT INVALID");
              else Serial.printf("[prov] saved %s (len=%u)\n", key.c_str(),
                            static_cast<unsigned>(val.length()));
            }
          }
        }
      } else if (line == "prov_status") {
        loadProvisionedCfg();
        const bool ssidSet = !gCfg.ssid.isEmpty() && gCfg.ssid != "CHANGE_ME";
        const bool passSet = !gCfg.pass.isEmpty() && gCfg.pass != "CHANGE_ME";
        const bool tokSet = gCfg.token.length() >= 8 && gCfg.token != "CHANGE_ME";
        Serial.printf(
            "[prov] status board=%s device_id=%s ssid_set=%d ssid_len=%u pass_set=%d token_set=%d token_len=%u gw_url=%s ca_ok=%d\n",
            cfg::kBoardEs3c28p ? "ES3C28P" : "N16R8-DEV",
            gCfg.deviceId.c_str(),
            ssidSet ? 1 : 0,
            ssidSet ? static_cast<unsigned>(gCfg.ssid.length()) : 0u,
            passSet ? 1 : 0,
            tokSet ? 1 : 0,
            tokSet ? static_cast<unsigned>(gCfg.token.length()) : 0u,
            gCfg.url.c_str(),
            gCaOk ? 1 : 0);
#ifdef MRBIT_BOARD_ES3C28P
      } else if (line.startsWith("ota_key ")) {
        Serial.println(ota::enroll(line.substring(8).c_str()) ? "OTA ENROLLED" : "OTA REJECTED");
      } else if (line.startsWith("ota_install ")) {
        if (fsm.state == State::Idle && WiFi.status() == WL_CONNECTED && time(nullptr) > 1700000000) {
          wss.closeNow("ota");
          if (ota::update(line.substring(12).c_str())) ESP.restart();
        }
        Serial.println("OTA REJECTED");
#endif
      } else if (line == "prov_reboot") {
        Serial.println("[prov] reboot");
        delay(50);
        ESP.restart();
      }
      line = "";
    } else if (line.length() < 1024 && c != '\0') {
      line += c;
    } else {
      overflow = true;
    }
  }
}

bool gSecretsOk = false;
bool gAudioOk = false;
bool gWifiBegun = false;
bool gTimeConfigured = false;
bool gWasWsConnected = false;
bool gHelloSent = false;
proto::VoiceTurn voice;
bool gTtsStopReceived = false;
uint32_t gWsOpenMs = 0;
uint32_t gLastWifiAttemptMs = 0;
uint32_t gTurnStartMs = 0;
uint32_t gLastBinaryMs = 0;
uint32_t gPlaybackStartMs = 0;
size_t gFramesSent = 0;
size_t gServerMaxFrames = cfg::kDefaultMaxFrames;
std::string gActiveTurnId;

void initWatchdog() {
  esp_task_wdt_config_t c = {};
  c.timeout_ms = cfg::kWatchdogTimeoutMs;
  c.idle_core_mask = 0;
  c.trigger_panic = true;
  esp_err_t e = esp_task_wdt_init(&c);
  if (e == ESP_ERR_INVALID_STATE) e = esp_task_wdt_reconfigure(&c);
  if (e != ESP_OK) Serial.printf("[wdt] init err=%d\n", static_cast<int>(e));
  e = esp_task_wdt_add(NULL);
  if (e != ESP_OK && e != ESP_ERR_INVALID_ARG) Serial.printf("[wdt] add err=%d\n", static_cast<int>(e));
  esp_task_wdt_reset();
}

bool secretsLookValid() {
  if (gCfg.ssid.isEmpty() || gCfg.ssid == "CHANGE_ME") return false;
  if (gCfg.pass == "CHANGE_ME") return false;
  if (gCfg.url.isEmpty() || gCfg.url == "CHANGE_ME") return false;
  if (gCfg.deviceId.isEmpty() || gCfg.deviceId == "CHANGE_ME") return false;
  if (gCfg.token.length() < 8 || gCfg.token == "CHANGE_ME") return false;
  return true;
}

String loadGatewayCaPem() {
  if (LittleFS.begin(false)) {
    File f = LittleFS.open("/certs/gateway_ca.pem", "r");
    if (f) {
      String pem = f.readString();
      f.close();
      if (pem.indexOf("BEGIN CERTIFICATE") >= 0) return pem;
    }
  }
#ifdef MRBIT_BOARD_ES3C28P
  return String(cfg::kDefaultPublicRootCaPem);
#else
  return String();
#endif
}

void enterTurnFault(const char* reason, uint32_t now, bool closeWs) {
  Serial.printf("[fault] %s\n", reason);
  audio.micEnable(false);
  audio.ampEnable(false);
  framer.reset();
  wss.endStream();
  if (wss.ready()) voice.abort();
  gActiveTurnId.clear();
  gTtsStopReceived = false;
  if (closeWs) {
    wss.closeNow(reason);
    gWasWsConnected = false;
    gHelloSent = false;
  } else {
    wss.discardBinary();
  }
  fsm.fault(now);
}

void enterFault(const char* reason, uint32_t now) {
  enterTurnFault(reason, now, true);
}

void sendAbortForActiveTurn() {
  if (!wss.connected()) return;
  const std::string ab = voice.abort();
  wss.sendText(ab.data(), ab.size());
  wss.discardBinary();
}

void endPlayback(uint32_t now) {
  wss.endStream();
  (void)now;
  audio.ampEnable(false);  // mute ngay; giu WSS mo cho luot sau (ping giu song)
  wss.discardBinary();
  gActiveTurnId.clear();
  gTtsStopReceived = false;
  fsm.toIdle();
  Serial.printf("[turn] done\n");
}

void maintainSessionHello(uint32_t now) {
  if (!wss.connected()) {
    if (gWasWsConnected) {
      gWasWsConnected = false;
      gHelloSent = false;
      gActiveTurnId.clear();
      gTtsStopReceived = false;
    }
    return;
  }
  if (!gWasWsConnected) {
    gWasWsConnected = true;
    gHelloSent = false;
    gWsOpenMs = now;
  }
  if (!gHelloSent) {
    if (!wss.sendHello(voice)) {
      wss.closeNow("hello_send");
      return;
    }
    gHelloSent = true;
    Serial.println("[wss] sent hello");
    return;
  }
  if (!wss.ready() && (now - gWsOpenMs) > cfg::kHelloTimeoutMs) {
    Serial.println("[wss] hello timeout");
    wss.closeNow("hello_timeout");
  }
}

void beginTurn(Direction dir, uint32_t now) {
  if (!gAudioOk || !gSecretsOk || !gCaOk) {
    enterTurnFault("config", now, false);
    return;
  }
  if (WiFi.status() != WL_CONNECTED) {
    enterFault("wifi_down", now);
    return;
  }
  if (!wss.connected()) {
    enterTurnFault("ws_down", now, false);
    return;
  }
  if (!wss.ready()) {
    Serial.println("[turn] waiting hello ack");
    return;
  }

  const char* src = (dir == Direction::ViToForeign) ? cfg::kSourceLang : cfg::kTargetLang;
  const char* dst = (dir == Direction::ViToForeign) ? cfg::kTargetLang : cfg::kSourceLang;
  const std::string start = voice.start(dir == Direction::ForeignToVi, cfg::kTargetLang);
  gActiveTurnId = voice.turnId();
  gTtsStopReceived = false;
  wss.discardBinary();

  if (!wss.sendText(start.data(), start.size())) {
    enterFault("start_send", now);
    return;
  }
  if (!fsm.startRecord(dir, now)) {
    gActiveTurnId.clear();
    return;
  }
  wss.beginStream(gActiveTurnId, now);
  gTurnStartMs = now;
  gFramesSent = 0;
  audio.ampEnable(false);  // fail-safe: im loa suot luc thu
  audio.micEnable(true);
  framer.reset();
  Serial.printf("[turn] start id=%s %s->%s\n", gActiveTurnId.c_str(), src, dst);
}

void streamFrames(uint32_t now) {
  for (int i = 0; i < 4 && gFramesSent < gServerMaxFrames; ++i) {
    if (audio.micQueued() < pcm::kFrameSamples) break;
    int16_t in[pcm::kFrameSamples];
    if (audio.micRead(in, pcm::kFrameSamples) != pcm::kFrameSamples) break;
    int16_t out[pcm::kFrameSamples];
    const size_t frames = framer.feed(in, pcm::kFrameSamples, out, 1);
    if (!frames) continue;
    if (!wss.sendBinaryChunk(reinterpret_cast<const uint8_t*>(out), pcm::kFrameBytes)) {
      enterFault("stream_send", now);
      return;
    }
    ++gFramesSent;
  }
}

void endTurn(uint32_t now) {
  // Xa het DMA -> ring buffer -> framer va pad 0 frame le cuoi cung TRUOC khi micEnable(false).
  const bool drained = pcm::drainAndFlushTurn(
      framer,
      gServerMaxFrames,
      gFramesSent,
      []() { return audio.pumpMic(); },
      [](int16_t* dst, size_t maxSamples) { return audio.micRead(dst, maxSamples); },
      []() { return audio.micQueued(); },
      [](const int16_t* frame) {
        return wss.sendBinaryChunk(reinterpret_cast<const uint8_t*>(frame), pcm::kFrameBytes);
      },
      []() { audio.micEnable(false); });

  if (!drained) {
    enterFault("stream_send", now);
    return;
  }

  if (gFramesSent == 0) {
    wss.endStream();
    sendAbortForActiveTurn();
    gActiveTurnId.clear();
    fsm.toIdle();
    Serial.println("[turn] empty -> aborted");
    return;
  }

  const std::string stop = voice.stop(gFramesSent);
  if (!wss.sendText(stop.data(), stop.size())) {
    enterFault("end_send", now);
    return;
  }
  wss.waitingReply(now);
  fsm.toWaiting(now);
  Serial.printf("[turn] stop id=%s frames=%lu\n", gActiveTurnId.c_str(),
                static_cast<unsigned long>(gFramesSent));
}

void pumpResultToAmp(uint32_t now) {
  uint8_t tmp[1280];
  for (int i = 0; i < 4; ++i) {
    const size_t spaceBytes = audio.ampSpace() * sizeof(int16_t);
    if (spaceBytes < sizeof(int16_t)) break;
    size_t cap = spaceBytes < sizeof(tmp) ? spaceBytes : sizeof(tmp);
    cap &= ~static_cast<size_t>(1);
    const size_t n = wss.popBinary(tmp, cap);
    if (n == 0) break;
    if (n & 1) {
      sendAbortForActiveTurn();
      enterTurnFault("odd_pcm", now, false);
      return;
    }
    const size_t pushed = audio.ampPush(reinterpret_cast<const int16_t*>(tmp), n / 2);
    if (pushed != n / 2) {
      sendAbortForActiveTurn();
      enterTurnFault("amp_overflow", now, false);
      return;
    }
    gLastBinaryMs = now;
  }
}

void pumpControlMessages(uint32_t now) {
  std::string text;
  while (wss.popText(text)) {
    proto::ServerMsg m;
    if (!proto::parseServerMessage(text, &m)) {
      Serial.printf("[proto] invalid msg err=%s\n", m.error.c_str());
      continue;
    }

    if (m.kind == proto::MsgKind::Hello) {
      unsigned long ack = 0;
      proto::jsonGetUint(text, "pcm_ack", &ack);
      if (!gHelloSent || wss.ready() || voice.receive(text) != proto::Event::Hello ||
          !wss.markHelloAcked(now, ack == 1)) {
        wss.closeNow("invalid_hello", wsproto::Failure::Fatal);
        enterTurnFault("invalid_hello", now, false);
        return;
      }
      gServerMaxFrames = voice.maxFrames < cfg::kDefaultMaxFrames ? voice.maxFrames : cfg::kDefaultMaxFrames;
      Serial.printf("[wss] hello ack max_frames=%u\n", static_cast<unsigned>(gServerMaxFrames));
      continue;
    }

    if (m.kind == proto::MsgKind::Pong || m.kind == proto::MsgKind::Journal ||
        m.kind == proto::MsgKind::Shadow) {
      continue;
    }

    // Loc ket qua luot cu den muon theo turn_id:
    if (!m.turnId.empty() && (gActiveTurnId.empty() || m.turnId != gActiveTurnId)) {
      Serial.printf("[proto] drop stale turn_id=%s (active=%s)\n", m.turnId.c_str(),
                    gActiveTurnId.c_str());
      continue;
    }

    if (m.kind == proto::MsgKind::Error) {
      Serial.printf("[gateway] error=%s\n", m.error.c_str());
      if (m.error == "unauthorized" || m.error == "forbidden" || m.error == "auth_not_configured") {
        wss.closeNow("auth_failed", wsproto::Failure::Fatal);
      }
      enterTurnFault("gateway_error", now, !wss.ready() || m.error == "hello_required" ||
                     m.error == "server_draining");
      return;
    }

    if (fsm.state != State::WaitingReply && fsm.state != State::Playing &&
        fsm.state != State::Recording) {
      continue;
    }

    const auto event = voice.receive(text);
    if (!wss.ready() || m.turnId.empty() || event == proto::Event::Error || event == proto::Event::Ignore) {
      enterFault("unexpected_sequence", now);
      return;
    }
    if (event == proto::Event::Skip || event == proto::Event::Stop) wss.endStream();
    else wss.validReply(now, event == proto::Event::Play);
    if (m.kind == proto::MsgKind::Stt) {
      // Do not write child speech or ASR text to the serial console. The
      // transcript is transient protocol data and is not needed for control.
      Serial.printf("[stt] received turn=%s\n", m.turnId.c_str());
      continue;
    }

    if (m.kind == proto::MsgKind::Translation) {
      // Keep diagnostics to language/status metadata. Never log translated
      // child speech or trade text on a physical serial connection.
      Serial.printf("[translation] %s->%s matched=%d turn=%s\n", m.sourceLang.c_str(),
                    m.destLang.c_str(), m.matched ? 1 : 0, m.turnId.c_str());
      if (m.matched && !m.translated.empty()) {
        gLastTranslated = m.translated.c_str();
      }
      continue;
    }

    if (m.kind == proto::MsgKind::Tts) {
      if (m.ttsState == "start") {
        if (fsm.state == State::WaitingReply || fsm.state == State::Playing) {
          gTtsStopReceived = false;
          audio.ampEnable(true);
          gPlaybackStartMs = now;
          gLastBinaryMs = now;
          fsm.toPlaying(now);
        }
      } else if (m.ttsState == "skipped") {
        Serial.printf("[tts] skipped reason=%s\n", m.reason.c_str());
        audio.ampEnable(false);
        wss.discardBinary();
        gActiveTurnId.clear();
        gTtsStopReceived = false;
        if (fsm.state == State::WaitingReply || fsm.state == State::Playing) {
          fsm.toIdle();
        }
      } else if (m.ttsState == "stop") {
        if (fsm.state == State::Playing) {
          gTtsStopReceived = true;
          gLastBinaryMs = now;
        }
      }
    }
  }
}

void runFsm(uint32_t now) {
#ifdef MRBIT_BOARD_ES3C28P
  if (now - gLastTouchPollMs >= 20) {
    gLastTouchPollMs = now;
    gTouchZone = display.pollTouchZone();
  }
#endif
  pttA.update(digitalRead(cfg::kPttViToForeign) == LOW || gTouchZone == 0, now);
  pttB.update(digitalRead(cfg::kPttForeignToVi) == LOW || gTouchZone == 1, now);

  // A press while waiting or playing must not start a new turn after TTS.
  if (fsm.state != State::Idle) {
    pttA.consumePress();
    pttB.consumePress();
  }
  maintainSessionHello(now);
  pumpControlMessages(now);
  if (fsm.state != State::Playing) {
    // Bo moi frame PCM roi rot ngoai phien Playing (sau khi abort/skip).
    wss.discardBinary();
  }

  switch (fsm.state) {
    case State::Idle: {
      audio.micEnable(false);
      const bool pressA = pttA.consumePress();
      const bool pressB = pttB.consumePress();
      // Nhan ca 2 nut cung luc: bo qua (khong mo nham huong).
      if (pressA && !pressB) beginTurn(Direction::ViToForeign, now);
      else if (pressB && !pressA) beginTurn(Direction::ForeignToVi, now);
      break;
    }
    case State::Recording: {
      audio.pumpMic();
      streamFrames(now);
      if (fsm.state != State::Recording) break;  // streamFrames co the fault
      if (!wss.connected()) {
        enterFault("ws_lost_recording", now);
        break;
      }
      // Nut kia duoc nhan trong luc dang thu = mo ho -> gui abort, huy luot, im lang.
      if (pttA.isPressed() && pttB.isPressed()) {
        sendAbortForActiveTurn();
        enterTurnFault("ptt_conflict", now, false);
        break;
      }
      const bool active = (fsm.dir == Direction::ViToForeign) ? pttA.isPressed() : pttB.isPressed();
      if (!active) {
        fsm.beginTail(now);  // giu tail ~180ms thu not am cuoi truoc khi xa DMA/framer
      }
      const unsigned long maxRecordMs =
          static_cast<unsigned long>(gServerMaxFrames) * static_cast<unsigned long>(cfg::kFrameMs);
      if (fsm.tailElapsed(now, cfg::kRecordTailMs) ||
          fsm.recordTimedOut(now, maxRecordMs) ||
          gFramesSent >= gServerMaxFrames) {
        endTurn(now);
      }
      break;
    }
    case State::WaitingReply: {
      audio.micEnable(false);
      if (!wss.connected()) {
        enterFault("ws_lost_reply", now);
        break;
      }
      if (fsm.waitTimedOut(now, cfg::kResultTimeoutMs)) {
        // Het timeout cho ket qua -> gui abort len gateway de huy luot treo.
        sendAbortForActiveTurn();
        enterTurnFault("result_timeout", now, false);
      }
      break;
    }
    case State::Playing: {
      pumpResultToAmp(now);
      if (fsm.state != State::Playing) break;
      audio.ampPump();
      if (gTtsStopReceived && audio.ampQueued() == 0 && wss.binaryPending() == 0 &&
          (now - gLastBinaryMs) >= cfg::kPlaybackEofMs) {
        endPlayback(now);
        break;
      }
      if (!wss.connected() && audio.ampQueued() == 0 && wss.binaryPending() == 0) {
        enterFault("ws_lost_playing", now);
        break;
      }
      if (fsm.playTimedOut(now, cfg::kPlaybackTimeoutMs)) {
        sendAbortForActiveTurn();
        enterTurnFault("playback_timeout", now, false);
      }
      break;
    }
    case State::Boot:
    case State::Fault:
    default: {
      audio.micEnable(false);
      audio.ampEnable(false);
      pttA.consumePress();
      pttB.consumePress();
      if (fsm.state == State::Fault && fsm.faultHoldElapsed(now, cfg::kFaultHoldMs)) fsm.toIdle();
      break;
    }
  }
}

void updateLed(uint32_t now) {
  bool on = false;
  switch (fsm.state) {
    case State::Recording:
      on = true;
      break;
    case State::WaitingReply:
      on = ((now / cfg::kLedBlinkSlowMs) % 2) == 0;
      break;
    case State::Playing:
    case State::Fault:
      on = ((now / cfg::kLedBlinkFastMs) % 2) == 0;
      break;
    default:
      on = false;
      break;
  }
#ifdef MRBIT_BOARD_ES3C28P
  // WS2812B GPIO42: do khi thu, xanh khi phat, vang khi cho, tat khi ranh.
  if (!on) rgbLedWrite(cfg::kLedStatus, 0, 0, 0);
  else if (fsm.state == State::Recording) rgbLedWrite(cfg::kLedStatus, 64, 0, 0);
  else if (fsm.state == State::Playing) rgbLedWrite(cfg::kLedStatus, 0, 64, 0);
  else rgbLedWrite(cfg::kLedStatus, 48, 32, 0);
#else
  digitalWrite(cfg::kLedStatus, on ? HIGH : LOW);
#endif
}

void updateDisplay() {
#ifdef MRBIT_BOARD_ES3C28P
  switch (fsm.state) {
    case State::Recording:
      display.showStatus("LISTENING", "", 0xF800);
      break;
    case State::WaitingReply:
      display.showStatus("TRANSLATING", "", 0xFFE0);
      break;
    case State::Playing:
      display.showStatus("PLAYING", gLastTranslated.c_str(), 0x07E0);
      break;
    case State::Fault:
      display.showStatus("FAULT", "CHECK SERIAL", 0xF81F);
      break;
    default:
      display.showStatus(wss.ready() ? "READY" : "CONNECTING",
                         gLastTranslated.c_str(), 0x07FF);
      break;
  }
#endif
}

void maintainWifi(uint32_t now) {
  if (!gSecretsOk) return;
  if (WiFi.status() == WL_CONNECTED) {
    if (!gTimeConfigured) {
      // Can gio dung cho kiem tra hieu luc chung chi TLS (mbedTLS X.509).
      configTime(0, 0, "pool.ntp.org", "time.google.com");
      gTimeConfigured = true;
    }
    return;
  }
  gTimeConfigured = false;
  if (now - gLastWifiAttemptMs < cfg::kWifiRetryMs) return;
  gLastWifiAttemptMs = now;
  Serial.println("[wifi] retry");
  WiFi.disconnect();
  WiFi.begin(gCfg.ssid.c_str(), gCfg.pass.c_str());
}

}  // namespace

void setup() {
  Serial.begin(115200);
#ifdef MRBIT_BOARD_ES3C28P
  Serial.println(ota::kBuildMarker);
#endif
  delay(50);
  pinMode(cfg::kPttViToForeign, INPUT_PULLUP);
  pinMode(cfg::kPttForeignToVi, INPUT_PULLUP);
#ifdef MRBIT_BOARD_ES3C28P
  rgbLedWrite(cfg::kLedStatus, 0, 0, 0);
  display.begin();
#else
  pinMode(cfg::kLedStatus, OUTPUT);
  digitalWrite(cfg::kLedStatus, LOW);
#endif
  pttA.debounceMs = cfg::kPttDebounceMs;
  pttB.debounceMs = cfg::kPttDebounceMs;

  initWatchdog();

  gAudioOk = audio.begin(cfg::kMicType);
  audio.ampEnable(false);  // fail-safe ngay ca khi begin loi
  if (!gAudioOk) Serial.println("[boot] audio init FAILED -> khong mo luot");
  Serial.printf("[boot] board=%s mic=%s\n", cfg::kBoardEs3c28p ? "ES3C28P" : "N16R8-DEV",
                cfg::kMicType == cfg::MicType::Es8311 ? "ES8311"
                : cfg::kMicType == cfg::MicType::Sph0645 ? "SPH0645" : "INMP441");

  loadProvisionedCfg();
  gSecretsOk = secretsLookValid();
  const String pem = loadGatewayCaPem();
  gCaOk = pem.indexOf("BEGIN CERTIFICATE") >= 0 && pem.indexOf("END CERTIFICATE") > 0;
  if (!gSecretsOk) Serial.println("[boot] NVS chua cau hinh");
  if (!gCaOk) Serial.println("[boot] thieu CA pin gateway (/certs/gateway_ca.pem)");

  if (gSecretsOk && gCaOk) {
    wss.configure(gCfg.url.c_str(), pem.c_str(), gCfg.deviceId.c_str(), gCfg.token.c_str());
    WiFi.mode(WIFI_STA);
    WiFi.setHostname(gCfg.deviceId.c_str());
    WiFi.setAutoReconnect(true);
    WiFi.begin(gCfg.ssid.c_str(), gCfg.pass.c_str());
    gWifiBegun = true;
    gLastWifiAttemptMs = millis();
  }
  fsm.toIdle();
}

void loop() {
  esp_task_wdt_reset();
  uint32_t now = millis();
  pollSerialProvisioning();
  maintainWifi(now);
  const bool wifiUp = gSecretsOk && WiFi.status() == WL_CONNECTED;
  const bool timeOk = time(nullptr) > 1700000000;
  wss.tick(now, wifiUp && timeOk);
  now = millis();
  runFsm(now);
  updateLed(now);
  updateDisplay();
  delay(2);
}
