#include <Arduino.h>
#include <LittleFS.h>
#include <Preferences.h>
#include <WiFi.h>
#include <esp_task_wdt.h>
#include <time.h>

#include <cstring>
#include <string>

#include "audio_hal.h"
#include "config.h"
#include "display_es3.h"
#include "fsm.h"
#include "pcm_proc.h"
#include "protocol.h"
#include "ptt.h"
#include "ws_client.h"

#if __has_include("gateway_ca_local.h")
#include "gateway_ca_local.h"
#endif

// hello -> listen.start -> PCM16 -> listen.stop -> stt -> translation -> tts + PCM.
// Fail-safe: amp OFF khi boot/Idle/loi/timeout; mat mang -> Fault (im lang), khong phat lai luot cu.
// Watchdog: task WDT 15s (treo -> reset -> boot mute); moi block TLS/IO deu ngan hon nguong.
namespace {

AudioHal& audio = AudioHal::instance();
Fsm fsm;
PttDebouncer pttA;
PttDebouncer pttB;
WssClient wss;
DisplayEs3 display;

// Cau hinh provisioning: NVS (namespace "mrbit") thang secrets.h neu co.
// Khong co API key cloud tren thiet bi; chi WiFi + device token rieng tung may.
struct ProvisionedCfg {
  String ssid, pass, url, deviceId, token;
};
ProvisionedCfg gCfg;
String gLastTranslated;
uint32_t gLastTouchPollMs = 0;
int gTouchZone = -1;

void loadProvisionedCfg() {
  gCfg.ssid = WIFI_SSID;
  gCfg.pass = WIFI_PASSWORD;
  gCfg.url = GATEWAY_WSS_URL;
  gCfg.deviceId = DEVICE_ID;
  gCfg.token = DEVICE_TOKEN;
#ifdef MRBIT_BOARD_ES3C28P
  if (gCfg.url == "wss://iot.example.com/ws") gCfg.url = "wss://mrbit-iot.onrender.com/ws/audio";
#endif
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

// Provisioning qua serial vat ly: "prov_set <key>=<value>" roi "prov_reboot".
// key: wifi_ssid|wifi_pass|gw_url|device_id|device_token. Chi dung khi cam USB truc tiep.
void pollSerialProvisioning() {
  static String line;
  while (Serial.available() > 0) {
    const char c = static_cast<char>(Serial.read());
    if (c == '\n' || c == '\r') {
      line.trim();
      if (line.startsWith("prov_set ")) {
        const String kv = line.substring(9);
        const int eq = kv.indexOf('=');
        if (eq > 0) {
          const String key = kv.substring(0, eq);
          const String val = kv.substring(eq + 1);
          Preferences prefs;
          if (prefs.begin("mrbit", false)) {
            prefs.putString(key.c_str(), val);
            prefs.end();
            Serial.printf("[prov] saved %s (len=%u)\n", key.c_str(),
                          static_cast<unsigned>(val.length()));
          }
        }
      } else if (line == "prov_reboot") {
        Serial.println("[prov] reboot");
        delay(50);
        ESP.restart();
      }
      line = "";
    } else if (line.length() < 256) {
      line += c;
    }
  }
}

bool gSecretsOk = false;
bool gCaOk = false;
bool gAudioOk = false;
bool gWifiBegun = false;
bool gTimeConfigured = false;
uint32_t gLastWifiAttemptMs = 0;
uint32_t gTurnStartMs = 0;
proto::VoiceTurn voice;
bool helloSent = false;
bool receivedStop = false;
uint32_t lastAmpWrite = 0;
uint32_t helloAt = 0;
uint32_t gFramesSent = 0;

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
#if defined(GATEWAY_CA_PEM)
  if (strlen(GATEWAY_CA_PEM) > 0) return String(GATEWAY_CA_PEM);
#endif
  if (!LittleFS.begin(false)) return String();
  File f = LittleFS.open("/certs/gateway_ca.pem", "r");
  if (!f) return String();
  String pem = f.readString();
  f.close();
  return pem;
}

void enterFault(const char* reason, uint32_t now) {
  Serial.printf("[fault] %s\n", reason);
  audio.micEnable(false);
  audio.ampEnable(false);
  if (wss.connected() && (fsm.state == State::Recording || fsm.state == State::WaitingReply ||
                          fsm.state == State::Playing)) {
    const auto abort = voice.abort();
    wss.sendText(abort.data(), abort.size());
  }
  helloSent = false;
  wss.closeNow(reason);
  fsm.fault(now);
}

void endPlayback(uint32_t now) {
  audio.ampEnable(false);  // mute ngay; giu WSS mo cho luot sau (ping giu song)
  fsm.toIdle();
  Serial.printf("[turn] done\n");
}

void beginTurn(Direction dir, uint32_t now) {
  if (!gAudioOk || !gSecretsOk || !gCaOk) {
    enterFault("config", now);
    return;
  }
  if (WiFi.status() != WL_CONNECTED) {
    enterFault("wifi_down", now);
    return;
  }
  if (!wss.connected()) {
    enterFault("ws_down", now);
    return;
  }
  const char* direction = (dir == Direction::ViToForeign) ? "vi_to_foreign" : "foreign_to_vi";
  const auto start = voice.start(dir == Direction::ForeignToVi, cfg::kTargetLang);
  if (!wss.sendText(start.data(), start.size())) {
    enterFault("start_send", now);
    return;
  }
  if (!fsm.startRecord(dir, now)) return;
  gTurnStartMs = now;
  gFramesSent = 0;
  receivedStop = false;
  audio.ampEnable(false);  // fail-safe: im loa suot luc thu
  audio.micEnable(true);
  Serial.printf("[turn] start dir=%s\n", direction);
}

void streamFrames(uint32_t now, bool drain = false) {
  const auto send = [](const uint8_t* data, size_t len) { return wss.sendBinaryChunk(data, len); };
  if (!pcm::sendFrames(audio, gFramesSent, voice.maxFrames, drain, send, esp_task_wdt_reset))
    enterFault("stream_send", now);
}

void endTurn(uint32_t now) {
  // Transfer queued DMA blocks before draining and padding the last ring frame.
  for (int i = 0; i < 6 && audio.pumpMic(); ++i) esp_task_wdt_reset();
  streamFrames(now, true);
  if (fsm.state != State::Recording) return;
  audio.micEnable(false);
  const auto end = voice.stop(gFramesSent);
  if (!wss.sendText(end.data(), end.size())) {
    enterFault("end_send", now);
    return;
  }
  fsm.toWaiting(now);
  Serial.printf("[turn] end frames=%lu\n", static_cast<unsigned long>(gFramesSent));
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
      enterFault("odd_pcm", now);
      return;
    }
    const size_t pushed = audio.ampPush(reinterpret_cast<const int16_t*>(tmp), n / 2);
    if (pushed != n / 2) {
      enterFault("amp_overflow", now);
      return;
    }
  }
}

void handleGateway(uint32_t now) {
  if (!wss.connected()) {
    helloSent = false;
    if (fsm.state == State::WaitingReply || fsm.state == State::Playing || fsm.state == State::Recording)
      enterFault("ws_lost", now);
    return;
  }
  if (!helloSent) {
    const auto hello = voice.hello(cfg::kTargetLang);
    helloSent = wss.sendText(hello.data(), hello.size());
    helloAt = now;
    return;
  }
  if (!voice.maxFrames && now - helloAt > cfg::kWsTimeoutMs) return enterFault("hello_timeout", now);
  std::string text;
  if (!wss.popText(text)) return;
  switch (voice.receive(text)) {
    case proto::Event::Translation: gLastTranslated = voice.text.c_str(); break;
    case proto::Event::Play:
      audio.ampEnable(true);
      fsm.toPlaying(now);
      break;
    case proto::Event::Stop: receivedStop = true; break;
    case proto::Event::Skip: endPlayback(now); break;
    case proto::Event::Error: enterFault(voice.error.c_str(), now); break;
    default: break;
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
  if (fsm.state == State::Playing || fsm.state == State::WaitingReply) {
    if (pttA.consumePress() || pttB.consumePress()) return enterFault("ptt_abort", now);
    if (!receivedStop && now - gTurnStartMs >= voice.deadlineMs) return enterFault("turn_timeout", now);
  }

  switch (fsm.state) {
    case State::Idle: {
      audio.micEnable(false);
      if (!helloSent || !voice.maxFrames) break;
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
      // Nut kia duoc nhan trong luc dang thu = mo ho -> huy luot, im lang.
      if (pttA.isPressed() && pttB.isPressed()) {
        enterFault("ptt_conflict", now);
        break;
      }
      const bool active = (fsm.dir == Direction::ViToForeign) ? pttA.isPressed() : pttB.isPressed();
      if (!active || gFramesSent >= voice.maxFrames ||
          now - gTurnStartMs >= voice.maxFrames * pcm::kFrameMs) endTurn(now);
      break;
    }
    case State::WaitingReply: {
      audio.micEnable(false);
      if (wss.binaryPending() > 0) {
        enterFault("binary_before_result", now);
        break;
      }
      if (!wss.connected()) {
        enterFault("ws_lost_reply", now);
        break;
      }
      break;
    }
    case State::Playing: {
      pumpResultToAmp(now);
      if (fsm.state != State::Playing) break;
      if (audio.ampPump()) lastAmpWrite = now;
      if (receivedStop && audio.ampQueued() == 0 && wss.binaryPending() == 0 &&
          now - lastAmpWrite >= cfg::kPlaybackEofMs) {
        endPlayback(now);
        break;
      }
      if (fsm.playTimedOut(now, cfg::kPlaybackTimeoutMs)) enterFault("playback_timeout", now);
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
      display.showStatus(gLastTranslated.isEmpty() ? "READY" : "READY",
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
  if (!gSecretsOk) Serial.println("[boot] secrets.h chua cau hinh (CHANGE_ME)");
  if (!gCaOk) Serial.println("[boot] thieu CA pin gateway (GATEWAY_CA_PEM hoac /certs/gateway_ca.pem)");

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
  const uint32_t now = millis();
  pollSerialProvisioning();
  maintainWifi(now);
  const bool wifiUp = gSecretsOk && WiFi.status() == WL_CONNECTED;
  const bool timeOk = time(nullptr) > 1700000000;
  wss.tick(now, wifiUp && timeOk);
  handleGateway(millis());
  runFsm(millis());
  updateLed(now);
  updateDisplay();
  delay(2);
}
