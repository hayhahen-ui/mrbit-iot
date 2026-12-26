#include <unity.h>
#include <cmath>
#include <cstring>
#include "audio_dsp.h"
#include "config.h"
#include "fsm.h"
#include "ws_protocol.h"

void setUp(void) {}
void tearDown(void) {}

static void test_pinout_forbids_psram_strapping_flash_usb_and_duplicates() {
  const int pins[] = {
      cfg::kPttViToForeign, cfg::kPttForeignToVi, cfg::kLedStatus,
      cfg::kMicBck, cfg::kMicWs, cfg::kMicSd,
      cfg::kAmpBck, cfg::kAmpWs, cfg::kAmpDout, cfg::kAmpSd,
  };
  const size_t count = sizeof(pins) / sizeof(pins[0]);
  for (size_t i = 0; i < count; ++i) {
    TEST_ASSERT_FALSE(cfg::isForbiddenGpio(pins[i]));
    for (size_t j = i + 1; j < count; ++j) {
      TEST_ASSERT_NOT_EQUAL(pins[i], pins[j]);
    }
  }
  TEST_ASSERT_TRUE(cfg::isForbiddenGpio(35));
  TEST_ASSERT_TRUE(cfg::isForbiddenGpio(36));
  TEST_ASSERT_TRUE(cfg::isForbiddenGpio(37));
  TEST_ASSERT_TRUE(cfg::isForbiddenGpio(0));
  TEST_ASSERT_TRUE(cfg::isForbiddenGpio(3));
  TEST_ASSERT_TRUE(cfg::isForbiddenGpio(45));
  TEST_ASSERT_TRUE(cfg::isForbiddenGpio(46));
}

static void test_pcm_frame_20ms_16khz_constants() {
  TEST_ASSERT_EQUAL_INT(16000, cfg::kSampleRate);
  TEST_ASSERT_EQUAL_INT(20, cfg::kFrameMs);
  TEST_ASSERT_EQUAL_UINT32(320, cfg::kFrameSamples);
  TEST_ASSERT_EQUAL_UINT32(640, cfg::kFrameBytes);
}

static void test_fsm_happy_path_and_direction_wire() {
  Fsm fsm;
  TEST_ASSERT_EQUAL(State::Boot, fsm.state);
  fsm.toIdle();
  TEST_ASSERT_TRUE(fsm.startRecord(Direction::ViToForeign, 1000));
  TEST_ASSERT_EQUAL(State::Recording, fsm.state);
  TEST_ASSERT_EQUAL_STRING("vi_to_foreign", directionToWire(fsm.dir));
  TEST_ASSERT_FALSE(fsm.startRecord(Direction::ForeignToVi, 1100));
  TEST_ASSERT_FALSE(fsm.recordTooShort(1500, cfg::kMinRecordMs));
  fsm.beginWaitReply(1500, false);
  TEST_ASSERT_EQUAL(State::WaitingReply, fsm.state);
  fsm.beginPlaying();
  TEST_ASSERT_EQUAL(State::Playing, fsm.state);
  fsm.finishPlaying();
  TEST_ASSERT_EQUAL(State::Idle, fsm.state);
  TEST_ASSERT_EQUAL_STRING("foreign_to_vi", directionToWire(Direction::ForeignToVi));
}

static void test_fsm_stuck_ptt_timeout_requires_release() {
  Fsm fsm;
  fsm.toIdle();
  TEST_ASSERT_TRUE(fsm.startRecord(Direction::ViToForeign, 1000));
  const unsigned long negotiatedMs = 750 * cfg::kFrameMs;
  TEST_ASSERT_FALSE(fsm.recordTimedOut(15999, negotiatedMs));
  TEST_ASSERT_TRUE(fsm.recordTimedOut(16000, negotiatedMs));
  fsm.beginWaitReply(16000, true);
  fsm.beginPlaying();
  fsm.finishPlaying();
  TEST_ASSERT_EQUAL(State::Idle, fsm.state);
  // Nut van dang bi ket -> cam bat dau luot moi
  fsm.onButtonsState(true, false);
  TEST_ASSERT_FALSE(fsm.startRecord(Direction::ViToForeign, 17000));
  // Chi sau khi nha ca 2 nut moi cho thu lai
  fsm.onButtonsState(false, false);
  TEST_ASSERT_TRUE(fsm.startRecord(Direction::ViToForeign, 17100));
}

static void test_fsm_short_tap_and_fault_recovery() {
  Fsm fsm;
  fsm.toIdle();
  TEST_ASSERT_TRUE(fsm.startRecord(Direction::ForeignToVi, 500));
  TEST_ASSERT_TRUE(fsm.recordTooShort(700, cfg::kMinRecordMs));
  fsm.cancelRecord();
  TEST_ASSERT_EQUAL(State::Idle, fsm.state);

  fsm.fault();
  TEST_ASSERT_EQUAL(State::Fault, fsm.state);
  TEST_ASSERT_FALSE(fsm.tryRecover(true, false));
  TEST_ASSERT_FALSE(fsm.tryRecover(false, true));
  TEST_ASSERT_TRUE(fsm.tryRecover(false, false));
  TEST_ASSERT_EQUAL(State::Idle, fsm.state);
}

static void test_button_debouncer() {
  ButtonDebouncer btn;
  TEST_ASSERT_FALSE(btn.update(true, 100, 30));
  TEST_ASSERT_FALSE(btn.update(true, 129, 30));
  TEST_ASSERT_TRUE(btn.update(true, 130, 30));
  TEST_ASSERT_TRUE(btn.update(false, 200, 30));
  TEST_ASSERT_FALSE(btn.update(false, 230, 30));
}

static void test_inmp441_conversion_and_dc_blocker() {
  TEST_ASSERT_EQUAL_INT16(32767, dsp::inmp441Raw32ToPcm16(0x7FFFFFFF));
  TEST_ASSERT_EQUAL_INT16(-32768, dsp::inmp441Raw32ToPcm16(static_cast<int32_t>(0x80000000u)));

  dsp::DcBlocker blocker;
  int16_t out = 0;
  for (int i = 0; i < 2000; ++i) {
    out = blocker.processSample(5000);  // DC offset thuan +5000
  }
  TEST_ASSERT_INT16_WITHIN(5, 0, out);

  // Tin hieu AC 1kHz + DC offset -> giu lai bien do AC
  blocker.reset();
  int16_t peak = 0;
  for (int i = 0; i < 1600; ++i) {
    const int16_t in = static_cast<int16_t>(4000 + 2000.0 * std::sin(2.0 * 3.14159265 * 1000.0 * i / 16000.0));
    const int16_t y = blocker.processSample(in);
    if (i > 1200 && y > peak) peak = y;
  }
  TEST_ASSERT_INT16_WITHIN(250, 2000, peak);
}

static void test_ws_url_requires_wss_and_parses_ports() {
  wsproto::WsUrl u;
  TEST_ASSERT_TRUE(wsproto::parseWssUrl("wss://iot.example.com/ws", u));
  TEST_ASSERT_EQUAL_STRING("iot.example.com", u.host);
  TEST_ASSERT_EQUAL_UINT16(443, u.port);
  TEST_ASSERT_EQUAL_STRING("/ws", u.path);

  TEST_ASSERT_TRUE(wsproto::parseWssUrl("wss://gw.local:8443/ws", u));
  TEST_ASSERT_EQUAL_STRING("gw.local", u.host);
  TEST_ASSERT_EQUAL_UINT16(8443, u.port);
  TEST_ASSERT_EQUAL_STRING("/ws", u.path);

  TEST_ASSERT_FALSE(wsproto::parseWssUrl("ws://iot.example.com/ws", u));
  TEST_ASSERT_FALSE(wsproto::parseWssUrl("wss://iot.example.com:0/ws", u));
  TEST_ASSERT_FALSE(wsproto::parseWssUrl("wss://iot.example.com/ws\r\nX:1", u));
}

static void test_ws_rfc6455_accept_key_vector() {
  char accept[32] = {};
  TEST_ASSERT_TRUE(wsproto::computeWsAcceptKey("dGhlIHNhbXBsZSBub25jZQ==", accept, sizeof(accept)));
  TEST_ASSERT_EQUAL_STRING("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", accept);
}

static void test_ws_frame_encode_mask_and_decode_header() {
  const uint8_t mask[4] = {0x37, 0xFA, 0x21, 0x3D};
  uint8_t hdr[14] = {};
  const size_t hlen = wsproto::encodeClientFrameHeader(0x02, cfg::kFrameBytes, mask, hdr);
  TEST_ASSERT_EQUAL_UINT32(8, hlen);
  TEST_ASSERT_EQUAL_HEX8(0x82, hdr[0]);
  TEST_ASSERT_EQUAL_HEX8(0xFE, hdr[1]);  // MASK=1 | 126
  TEST_ASSERT_EQUAL_HEX8(0x02, hdr[2]);  // 640 >> 8
  TEST_ASSERT_EQUAL_HEX8(0x80, hdr[3]);  // 640 & 0xFF

  wsproto::FrameHeader parsed;
  TEST_ASSERT_EQUAL_INT(1, wsproto::parseServerFrameHeader(hdr, hlen, parsed));
  TEST_ASSERT_TRUE(parsed.fin);
  TEST_ASSERT_EQUAL_UINT8(0x02, parsed.opcode);
  TEST_ASSERT_TRUE(parsed.masked);
  TEST_ASSERT_EQUAL_UINT64(640, parsed.payloadLen);

  uint8_t payload[4] = {'H', 'e', 'l', 'l'};
  wsproto::applyWsMask(payload, 4, mask);
  wsproto::applyWsMask(payload, 4, mask);
  TEST_ASSERT_EQUAL_MEMORY("Hell", payload, 4);
}

static void test_ws_json_protocol_matches_server() {
  char buf[256] = {};
  const size_t hn = wsproto::buildHelloJson(buf, sizeof(buf), "vi", "ko");
  TEST_ASSERT_TRUE(hn > 0);
  TEST_ASSERT_EQUAL_STRING(
      "{\"type\":\"hello\",\"source\":\"vi\",\"target\":\"ko\","
      "\"audio_params\":{\"format\":\"pcm16\",\"sample_rate\":16000,\"channels\":1,\"frame_duration\":20}}",
      buf);
  TEST_ASSERT_EQUAL_UINT32(0, wsproto::buildHelloJson(buf, sizeof(buf), "vi", "vi"));

  const size_t sn = wsproto::buildListenStartJson(buf, sizeof(buf), "vi", "ko", "t1");
  TEST_ASSERT_TRUE(sn > 0);
  TEST_ASSERT_EQUAL_STRING(
      "{\"type\":\"listen\",\"state\":\"start\",\"source\":\"vi\",\"target\":\"ko\",\"turn_id\":\"t1\","
      "\"audio_params\":{\"format\":\"pcm16\",\"sample_rate\":16000,\"channels\":1,\"frame_duration\":20}}",
      buf);

  const size_t en = wsproto::buildListenStopJson(buf, sizeof(buf), "t1");
  TEST_ASSERT_TRUE(en > 0);
  TEST_ASSERT_EQUAL_STRING("{\"type\":\"listen\",\"state\":\"stop\",\"turn_id\":\"t1\"}", buf);

  const size_t an = wsproto::buildAbortJson(buf, sizeof(buf), "t1");
  TEST_ASSERT_TRUE(an > 0);
  TEST_ASSERT_EQUAL_STRING("{\"type\":\"abort\",\"turn_id\":\"t1\"}", buf);
}

static void test_secrets_validation_rejects_placeholders() {
  TEST_ASSERT_FALSE(wsproto::isProvisionedValue("CHANGE_ME"));
  TEST_ASSERT_FALSE(wsproto::isProvisionedValue(""));
  TEST_ASSERT_TRUE(wsproto::isProvisionedValue("tok_real_01"));
  TEST_ASSERT_FALSE(wsproto::isValidRootCaPem("CHANGE_ME"));
  TEST_ASSERT_TRUE(wsproto::isValidRootCaPem("-----BEGIN CERTIFICATE-----\nMII...\n-----END CERTIFICATE-----\n"));
}

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_pinout_forbids_psram_strapping_flash_usb_and_duplicates);
  RUN_TEST(test_pcm_frame_20ms_16khz_constants);
  RUN_TEST(test_fsm_happy_path_and_direction_wire);
  RUN_TEST(test_fsm_stuck_ptt_timeout_requires_release);
  RUN_TEST(test_fsm_short_tap_and_fault_recovery);
  RUN_TEST(test_button_debouncer);
  RUN_TEST(test_inmp441_conversion_and_dc_blocker);
  RUN_TEST(test_ws_url_requires_wss_and_parses_ports);
  RUN_TEST(test_ws_rfc6455_accept_key_vector);
  RUN_TEST(test_ws_frame_encode_mask_and_decode_header);
  RUN_TEST(test_ws_json_protocol_matches_server);
  RUN_TEST(test_secrets_validation_rejects_placeholders);
  return UNITY_END();
}
