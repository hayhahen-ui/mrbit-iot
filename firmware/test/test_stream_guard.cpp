#include <cassert>
#include <cstdio>
#include <cstring>
#include "config.h"
#include "stream_guard.h"
#include "ws_protocol.h"

int main() {
  wsproto::StreamGuard g;
  assert(!g.expired(60000));
  g.start("1", 0);
  assert(!g.expired(13999) && g.expired(14000));
  g.clear();
  assert(!g.expired(120000));

  uint8_t pcm[640];
  std::memset(pcm, 1, sizeof pcm);
  // Same 100-frame fixture as the real Node gateway test, CRC via node:zlib.
  const std::string ack = R"({"type":"pcm_ack","turn_id":"1","seq":100,"crc32":317463044})";
  g.start("1", 1);
  for (int i = 0; i < 99; ++i) g.sent(pcm, sizeof pcm);
  assert(!g.receipt(ack, true, 2000));
  g.sent(pcm, sizeof pcm);
  assert(!g.receipt(ack, false, 10000));
  assert(!g.receipt(ack + "x", true, 11000));
  assert(!g.receipt(R"({"type":"pcm_ack","turn_id":"1","seq":100,"crc32":317463045})", true, 12000));
  assert(!g.receipt(R"({"type":"pcm_ack","turn_id":"2","seq":100,"crc32":317463044})", true, 13000));
  assert(g.expired(14001));

  const uint32_t base = UINT32_MAX - 3000u;
  g.start("1", base);
  for (int i = 0; i < 200; ++i) g.sent(pcm, sizeof pcm);
  assert(g.receipt(ack, true, base + 4000u));
  assert(!g.receipt(ack, true, base + 13000u));
  assert(!g.expired(base + 17999u) && g.expired(base + 18000u));
  assert(!g.receipt(R"({"type":"pcm_ack","turn_id":"1","seq":200,"crc32":162868093})", true, base + 18000u));
  g.start("2", 0);
  g.playedFrame(10000);
  assert(g.expired(14000));
  g.start("3", 1000);
  g.waiting(1100);
  g.reply(12000, true);
  g.playedFrame(18000);
  assert(!g.expired(31999) && g.expired(32000));

  g.start("legacy", 1, false);
  assert(!g.expired(30001));
  g.waiting(30001);
  g.waiting(40000);
  assert(g.expired(44001));
  g.start("no-progress", 0);
  g.waiting(13000);
  g.playedFrame(13999);
  assert(g.expired(14000));
  g.start("1", 0);
  for (int i = 0; i < 100; ++i) g.sent(pcm, sizeof pcm - 1);
  assert(!g.receipt(ack, true, 1000));
  wsproto::ReconnectBackoff bo;
  bo.init(cfg::kWsRetryBaseMs, cfg::kWsRetryMaxMs, cfg::kWsStableSessionMs);
  static_assert(cfg::kWsRetryMaxMs == cfg::kWsRetryBaseMs * 16, "cap reconnect at 16x");
  unsigned long expected = cfg::kWsRetryBaseMs;
  for (unsigned i = 0; i < 6; ++i) {
    bo.onConnected(0);
    bo.onHelloAck(1);
    bo.onDisconnect(14000, true);
    expected *= 2;
    if (expected > cfg::kWsRetryMaxMs) expected = cfg::kWsRetryMaxMs;
    assert(bo.currentMs == expected);
    bo.schedule(14000, 0);
    assert(!bo.canAttempt(13999 + bo.currentMs) && bo.canAttempt(14000 + bo.currentMs));
  }
  bo.onConnected(0);
  bo.onHelloAck(1);
  bo.tickOpen(30000);
  bo.onDisconnect(45000, true);
  assert(bo.currentMs == 2 * cfg::kWsRetryBaseMs);
  puts("stream guard idle/deadline/CRC/auth/order/wrap/backoff OK");
}
