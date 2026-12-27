#pragma once
#include <cstddef>
#include <cstdint>

// Provision credentials at runtime only. Reject local overlays even on developer builds.
#if __has_include("secrets.h") || __has_include("gateway_ca_local.h")
#error "Remove local credential headers before building. Use NVS provisioning."
#endif
#if defined(WIFI_SSID) || defined(WIFI_PASSWORD) || defined(DEVICE_TOKEN) || defined(DEVICE_ID) || defined(GATEWAY_WSS_URL) || defined(GATEWAY_CA_PEM) || defined(MRBIT_ALLOW_INSECURE) || defined(MRBIT_ENABLE_TX) || defined(MRBIT_ENABLE_LTE) || defined(MRBIT_ENABLE_5G)
#error "Only runtime provisioning and verified TLS are supported. Cellular TX is disabled."
#endif

// Pinout ESP32-S3 N16R8 — CAM GPIO 35/36/37 (Octal PSRAM) va strapping 0/3/45/46.
// Doi chieu docs/references/PINOUT_NOTES.md truoc khi sua.
namespace cfg {
enum class MicType : uint8_t { Inmp441, Sph0645, Es8311 };

#ifndef MRBIT_MIC_SPH0645
#define MRBIT_MIC_SPH0645 0
#endif
#ifdef MRBIT_BOARD_ES3C28P
constexpr MicType kMicType = MicType::Es8311;
#else
constexpr MicType kMicType = MRBIT_MIC_SPH0645 ? MicType::Sph0645 : MicType::Inmp441;
#endif

#ifndef MRBIT_DISPLAY
#define MRBIT_DISPLAY 1
#endif
#ifndef MRBIT_TOUCH_PTT
#define MRBIT_TOUCH_PTT 1
#endif
#ifdef MRBIT_BOARD_ES3C28P
// ---- Board profile ES3C28P (LCDWIKI/QDtech, ESP32-S3R8 N16R8) ----
// Pinout: LCDWIKI ES3C28P&ES3N28P ESP-IDF Demo Instructions CR2025-MI6890,
// bang 2.1 (xem docs/ES3C28P.md). GPIO35/36/37 = Octal PSRAM, CAM dung.
// GPIO45 (BL) va GPIO46 (LCD DC) la strapping nhung bo thiet ke dung lam
// output sau boot theo tai lieu hang; khong keo cac chan nay khi reset.
constexpr bool kBoardEs3c28p = true;
constexpr int kPttViToForeign = 14;   // nut ngoai header Expand, INPUT_PULLUP
constexpr int kPttForeignToVi = 21;   // nut ngoai header Expand, INPUT_PULLUP
constexpr int kLedStatus = 42;        // WS2812B RGB tren bo (rgbLedWrite)
constexpr int kAmpEn = 1;             // Audio_EN: LOW = bat ampli, HIGH = tat (fail-safe)
constexpr int kI2cSda = 16, kI2cScl = 15;              // ES8311 0x18 + FT6336G 0x38
constexpr int kI2sMclk = 4, kI2sBclk = 5, kI2sDin = 6, kI2sWs = 7, kI2sDout = 8;
constexpr int kTftCs = 10, kTftMosi = 11, kTftSck = 12, kTftMiso = 13;
constexpr int kTftDc = 46, kTftBl = 45;               // TFT_RST noi EN/CHIP_PU
constexpr int kTouchRst = 18, kTouchInt = 17;
constexpr int kBatAdc = 9;                            // ADC1_CH8, chia ap ~1/2
constexpr uint8_t kEs8311Addr = 0x18;
constexpr uint8_t kFt6336Addr = 0x38;
constexpr int kEs8311Volume = 70;     // 0..100, chinh khi co bo that
constexpr int kEs8311MicGainDb = 24;  // digital gain sau PGA analog (0..42, buoc 6)
#else
constexpr bool kBoardEs3c28p = false;
constexpr int kPttViToForeign = 4;   // nut A: Viet -> ngon ngu dich
constexpr int kPttForeignToVi = 5;   // nut B: ngon ngu dich -> Viet
constexpr int kLedStatus = 6;
constexpr int kAmpSdMode = 9;        // MAX98357A SD_MODE: LOW = shutdown (mute cung), HIGH = enable
constexpr int kMicBck = 14, kMicWs = 15, kMicSd = 16;   // I2S0 mic INMP441/SPH0645
constexpr int kAmpBck = 17, kAmpWs = 18, kAmpDout = 8;  // I2S1 MAX98357A
#endif

constexpr int kSampleRate = 16000;
constexpr int kFrameMs = 20;
constexpr int kFrameSamples = kSampleRate * kFrameMs / 1000;  // 320 mau = 640 byte PCM16
constexpr size_t kFrameBytes = static_cast<size_t>(kFrameSamples) * sizeof(int16_t);  // 640 byte
constexpr size_t kMicRingSamples = 4096;  // 256 ms dem mic -> WSS
constexpr size_t kAmpRingSamples = 4096;  // 256 ms dem result -> loa

// Dong bo hang so timeout / keepalive / gioi han ghi am voi Gateway /ws/audio:
// - Gateway WS_MAX_AUDIO_SECONDS mac dinh 55s (2750 frame), firmware gioi han PTT 30s (1500 frame)
//   va tu cap theo max_frames trong goi hello cua server.
// - Gateway WS_TURN_TIMEOUT_MS mac dinh 25s (<30s), firmware cho toi da 28s (<30s) roi gui abort.
// - Gateway WS_HEARTBEAT_MS = 30s, firmware ping moi 15s, coi server im lang sau 30s.
constexpr unsigned long kGatewayMaxAudioSeconds = 55;
constexpr size_t kGatewayMaxAudioFrames = kGatewayMaxAudioSeconds * (1000 / kFrameMs);  // 2750 frame
constexpr unsigned long kMaxRecordMs = 30000;         // dong bo AUDIO_MAX_TURN_MS = 30s (<= gateway 55s)
constexpr size_t kDefaultMaxFrames = kMaxRecordMs / kFrameMs;  // 1500 frame
constexpr unsigned long kRecordTailMs = 180;          // giu tail ~150-200ms sau khi nha PTT truoc khi xa DMA/framer
constexpr unsigned long kHelloTimeoutMs = 8000;       // cho phan hoi hello sau HTTP 101
constexpr unsigned long kGatewayTurnTimeoutDefaultMs = 25000;
constexpr unsigned long kGatewayTurnTimeoutMaxMs = 29500;
constexpr unsigned long kResultTimeoutMs = 28000;     // <30s (gateway turn deadline 25s); het han -> gui abort
constexpr unsigned long kPlaybackTimeoutMs = 60000;
constexpr unsigned long kPlaybackEofMs = 120;         // xa het TX ring + DMA sau khi nhan tts.stop
constexpr size_t kMaxTurnsPerSession = 100;           // dong bo WS_MAX_TURNS_PER_SESSION
constexpr size_t kMaxTextChars = 2000;                // dong bo MAX_TEXT_LENGTH

// Watchdog & timeout tung chang trong openConnection_ de khong reboot loop khi Render cold-start:
constexpr unsigned long kWatchdogTimeoutMs = 15000;   // task WDT 15s; treo -> reset -> boot mute
constexpr unsigned long kWsConnectTimeoutMs = 6000;   // chang 1: TCP + TLS connect (6s < 15s WDT)
constexpr unsigned long kWsHandshakeTimeoutSec = 6;   // NetworkClientSecure::setHandshakeTimeout tinh bang GIAY
constexpr unsigned long kWsUpgradeTimeoutMs = 6000;   // chang 2: doc HTTP 101 header (6s < 15s WDT, co feed WDT)
constexpr unsigned long kWsIoTimeoutMs = 3000;        // socket read/write stream timeout

constexpr unsigned long kWsTimeoutMs = 30000;         // khop WS_HEARTBEAT_MS = 30s cua gateway
constexpr unsigned long kPingIntervalMs = 15000;      // WS ping 15s < server heartbeat 30s
constexpr unsigned long kWsStableSessionMs = 30000;   // chi reset backoff sau phien on dinh >= 30s + da hello
constexpr unsigned long kFaultHoldMs = 2000;          // giu trang thai Fault (LED) roi ve Idle
constexpr unsigned long kWifiRetryMs = 5000;
constexpr unsigned long kWsRetryBaseMs = 5000;
constexpr unsigned long kWsRetryMaxMs = 60000;
constexpr int kLedBlinkFastMs = 120;
constexpr int kLedBlinkSlowMs = 250;
constexpr uint32_t kPttDebounceMs = 25;
constexpr const char* kSourceLang = "vi";
constexpr const char* kTargetLang = "ko";  // MVP Viet <-> Han; server chap nhan en/ko/zh/ru

static_assert(kFrameSamples == 320, "PCM16 20ms @16kHz = 320 mau");
static_assert(kFrameBytes == 640, "PCM16 20ms @16kHz = 640 byte");
static_assert((kMicRingSamples & (kMicRingSamples - 1)) == 0, "ring phai power-of-two");
static_assert((kAmpRingSamples & (kAmpRingSamples - 1)) == 0, "ring phai power-of-two");
static_assert(kRecordTailMs >= 150 && kRecordTailMs <= 200, "tail giu sau nha PTT phai 150..200ms");
static_assert(kMaxRecordMs <= kGatewayMaxAudioSeconds * 1000 && kDefaultMaxFrames <= kGatewayMaxAudioFrames,
              "gioi han thu am firmware phai <= gioi han gateway");
static_assert(kGatewayTurnTimeoutDefaultMs < kResultTimeoutMs && kResultTimeoutMs < 30000 &&
              kGatewayTurnTimeoutMaxMs < 30000, "timeout cho ket qua phai nam giua gateway 25s va 30s");
static_assert(kPlaybackTimeoutMs >= kGatewayMaxAudioSeconds * 1000,
              "playback timeout phai >= thoi luong thu am toi da cua gateway");
static_assert(kWsConnectTimeoutMs < kWatchdogTimeoutMs && kWsUpgradeTimeoutMs < kWatchdogTimeoutMs,
              "timeout tung chang WSS phai < WDT de tranh reboot loop khi Render cold-start");
static_assert(kPingIntervalMs < kWsTimeoutMs, "WS ping interval phai nho hon heartbeat gateway");

constexpr bool isForbiddenPin(int p) {
  return p == 35 || p == 36 || p == 37 ||  // Octal PSRAM (N16R8)
         p < 0 || p > 48;
}
#ifdef MRBIT_BOARD_ES3C28P
constexpr bool boardPinsOk() {
  const int pins[] = {kPttViToForeign, kPttForeignToVi, kLedStatus, kAmpEn,
                      kI2cSda, kI2cScl, kI2sMclk, kI2sBclk, kI2sDin, kI2sWs,
                      kI2sDout, kTftCs, kTftMosi, kTftSck, kTftMiso, kTftDc,
                      kTftBl, kTouchRst, kTouchInt, kBatAdc};
  for (size_t i = 0; i < sizeof(pins) / sizeof(pins[0]); ++i) {
    if (isForbiddenPin(pins[i])) return false;
    for (size_t j = i + 1; j < sizeof(pins) / sizeof(pins[0]); ++j) {
      if (pins[i] == pins[j]) return false;
    }
  }
  return true;
}
static_assert(boardPinsOk(), "ES3C28P: trung GPIO hoac GPIO cam 35/36/37");
#else
constexpr bool isStrappingPin(int p) { return p == 0 || p == 3 || p == 45 || p == 46; }
static_assert(!isForbiddenPin(kPttViToForeign) && !isStrappingPin(kPttViToForeign), "GPIO cam");
static_assert(!isForbiddenPin(kPttForeignToVi) && !isStrappingPin(kPttForeignToVi), "GPIO cam");
static_assert(!isForbiddenPin(kLedStatus) && !isStrappingPin(kLedStatus), "GPIO cam");
static_assert(!isForbiddenPin(kAmpSdMode) && !isStrappingPin(kAmpSdMode), "GPIO cam");
static_assert(!isForbiddenPin(kMicBck) && !isForbiddenPin(kMicWs) && !isForbiddenPin(kMicSd), "GPIO mic cam");
static_assert(!isForbiddenPin(kAmpBck) && !isForbiddenPin(kAmpWs) && !isForbiddenPin(kAmpDout), "GPIO amp cam");
constexpr bool pinsDistinct() {
  const int pins[] = {kPttViToForeign, kPttForeignToVi, kLedStatus, kAmpSdMode,
                      kMicBck, kMicWs, kMicSd, kAmpBck, kAmpWs, kAmpDout};
  for (size_t i = 0; i < sizeof(pins) / sizeof(pins[0]); ++i) {
    for (size_t j = i + 1; j < sizeof(pins) / sizeof(pins[0]); ++j) {
      if (pins[i] == pins[j]) return false;
    }
  }
  return true;
}
static_assert(pinsDistinct(), "trung GPIO");
#endif
}  // namespace cfg
