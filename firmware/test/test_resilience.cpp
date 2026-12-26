// Host test cho firmware buffer drain + zero-pad truoc micEnable(false),
// PTT tail ~180ms, WDT per-stage cold-start guard, backoff on dinh >=30s, va timeout abort.
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "config.h"
#include "fsm.h"
#include "pcm_proc.h"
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
  // 1. Kiem tra hang so dong bo giua firmware config.h va gateway /ws/audio.
  CHECK(cfg::kSampleRate == 16000);
  CHECK(cfg::kFrameMs == 20);
  CHECK(cfg::kFrameSamples == 320);
  CHECK(cfg::kFrameBytes == 640);
  CHECK(cfg::kRecordTailMs >= 150 && cfg::kRecordTailMs <= 200);
  CHECK(cfg::kResultTimeoutMs == 28000 && cfg::kResultTimeoutMs < 30000);
  CHECK(cfg::kPingIntervalMs == 15000 && cfg::kWsTimeoutMs == 30000);
  CHECK(cfg::kWsConnectTimeoutMs < cfg::kWatchdogTimeoutMs);
  CHECK(cfg::kWsUpgradeTimeoutMs < cfg::kWatchdogTimeoutMs);
  CHECK(cfg::kWsStableSessionMs == 30000);

  // 2. endTurn: giu tail ~180ms sau khi nha PTT, xa het DMA + ring + framer,
  //    pad 0 frame le cuoi cung TRUOC khi goi micEnable(false).
  {
    Fsm fsm;
    fsm.toIdle();
    CHECK(fsm.startRecord(Direction::ViToForeign, 1000));
    CHECK(!fsm.inTail());
    // Nha nut PTT tai t = 2000ms -> bat dau giu tail 180ms.
    fsm.beginTail(2000);
    CHECK(fsm.inTail());
    CHECK(!fsm.tailElapsed(2000 + cfg::kRecordTailMs - 1, cfg::kRecordTailMs));
    CHECK(fsm.tailElapsed(2000 + cfg::kRecordTailMs, cfg::kRecordTailMs));

    // Gia lap DMA co 3 dot mau con sot (200 + 200 + 100 = 500 mau),
    // ring dang co san 200 mau, framer dang giu 50 mau -> tong 750 mau = 2 frame 320 + 1 frame le 110 mau (pad 210 so 0).
    int16_t ringStorage[cfg::kMicRingSamples];
    pcm::Ring ring(ringStorage, cfg::kMicRingSamples);
    pcm::Framer framer;

    std::vector<int16_t> initCarry(50);
    for (int i = 0; i < 50; ++i) initCarry[static_cast<size_t>(i)] = static_cast<int16_t>(1 + i);
    int16_t dummyOut[pcm::kFrameSamples];
    CHECK(framer.feed(initCarry.data(), initCarry.size(), dummyOut, 1) == 0);
    CHECK(framer.pending() == 50);

    std::vector<int16_t> initRing(200);
    for (int i = 0; i < 200; ++i) initRing[static_cast<size_t>(i)] = static_cast<int16_t>(51 + i);
    CHECK(ring.write(initRing.data(), initRing.size()) == 200);

    const size_t dmaBatches[3] = {200, 200, 100};
    int dmaIdx = 0;
    int nextSampleVal = 251;
    bool micEnabled = true;
    bool sendAfterMicOff = false;
    std::vector<std::vector<int16_t>> sentFrames;
    size_t framesSent = 0;

    const bool ok = pcm::drainAndFlushTurn(
        framer,
        cfg::kDefaultMaxFrames,
        framesSent,
        [&]() -> size_t {
          if (!micEnabled || dmaIdx >= 3) return 0;
          const size_t count = dmaBatches[dmaIdx++];
          std::vector<int16_t> batch(count);
          for (size_t i = 0; i < count; ++i) batch[i] = static_cast<int16_t>(nextSampleVal++);
          return ring.write(batch.data(), count);
        },
        [&](int16_t* dst, size_t maxSamples) -> size_t {
          if (!micEnabled) return 0;  // micEnable(false) reset ring tren thiet bi that!
          return ring.read(dst, maxSamples);
        },
        [&]() -> size_t { return micEnabled ? ring.available() : 0; },
        [&](const int16_t* frame) -> bool {
          if (!micEnabled) sendAfterMicOff = true;
          sentFrames.emplace_back(frame, frame + pcm::kFrameSamples);
          return true;
        },
        [&]() {
          micEnabled = false;
          ring.reset();
        });

    CHECK(ok);
    CHECK(!micEnabled);
    CHECK(!sendAfterMicOff);  // Tat ca frame phai duoc gui TRUOC khi micEnable(false)!
    CHECK(ring.empty());
    CHECK(framer.pending() == 0);
    CHECK(framesSent == 3 && sentFrames.size() == 3);

    // Kiem tra lien tuc 750 mau (1..750) va 210 mau cuoi cua frame thu 3 duoc pad bang 0.
    for (size_t f = 0; f < 3; ++f) {
      for (size_t s = 0; s < pcm::kFrameSamples; ++s) {
        const size_t idx = f * pcm::kFrameSamples + s;
        if (idx < 750) {
          CHECK(sentFrames[f][s] == static_cast<int16_t>(idx + 1));
        } else {
          CHECK(sentFrames[f][s] == 0);
        }
      }
    }
  }

  // 3. Watchdog cold-start simulation: Render cold-start keo dai ~48s qua nhieu lan thu
  //    (moi chang TLS 6s + HTTP 101 6s co feed WDT) KHONG bao gio cham nguong WDT 15s.
  {
    wsproto::WatchdogGuardSim wdt;
    wdt.timeoutMs = cfg::kWatchdogTimeoutMs;
    unsigned long nowMs = 0;
    wdt.feed(nowMs);

    // 4 lan thu ket noi that bai trong luc Render dang cold-start (tong > 48s):
    for (int attempt = 0; attempt < 4; ++attempt) {
      // Chang 1: TLS connect timeout 6000ms -> feed WDT
      wdt.advanceStage(nowMs, cfg::kWsConnectTimeoutMs);
      // Chang 2: HTTP 101 header wait 6000ms (trong thuc te doc theo vong lap 2ms feed WDT lien tuc;
      // ngay ca truong hop te nhat 1 chang 6000ms cung < 15000ms WDT!)
      wdt.advanceStage(nowMs, cfg::kWsUpgradeTimeoutMs);
      // Main loop delay + backoff tick (feed WDT moi 2ms, gia lap buoc 1000ms)
      for (int b = 0; b < 5; ++b) wdt.advanceStage(nowMs, 1000);
    }
    CHECK(!wdt.panicked);
    CHECK(wdt.maxElapsedMs == 6000 && wdt.maxElapsedMs < cfg::kWatchdogTimeoutMs);

    // Nguoc lai: neu gop chung 2 chang 10s + 10s khong feed WDT nhu ban cu -> panic!
    wsproto::WatchdogGuardSim oldWdt;
    oldWdt.timeoutMs = 15000;
    unsigned long t2 = 0;
    oldWdt.feed(t2);
    oldWdt.advanceStage(t2, 20000);
    CHECK(oldWdt.panicked);
  }

  // 4. Reconnect backoff: KHONG reset khi vua mo 101 ma ngat som; CHI reset sau hello ack + >=30s on dinh.
  {
    wsproto::ReconnectBackoff bo;
    bo.init(cfg::kWsRetryBaseMs, cfg::kWsRetryMaxMs, cfg::kWsStableSessionMs);
    CHECK(bo.currentMs == 5000);
    CHECK(bo.canAttempt(0));

    // Lan 1 that bai -> 10s
    bo.onAttemptStart(100);
    bo.onConnectFail();
    CHECK(bo.currentMs == 10000);
    CHECK(!bo.canAttempt(10099));
    CHECK(bo.canAttempt(10100));

    // Lan 2: mo duoc 101 tai t=10100, tham chi nhan hello, nhung ngat som sau 12s (< 30s stable) -> tang len 20s!
    bo.onAttemptStart(10100);
    bo.onConnected(10200);
    CHECK(bo.currentMs == 10000);  // chua reset!
    bo.onHelloAck(10300);
    bo.tickOpen(22000);            // moi mo 11.8s < 30s -> chua reset!
    CHECK(bo.currentMs == 10000);
    bo.onDisconnect(22000);
    CHECK(bo.currentMs == 20000);  // phien khong on dinh -> tang backoff!

    // Lan 3: mo duoc 101 nhung KHONG nhan hello ack suot 35s roi ngat -> van tang len 40s!
    CHECK(!bo.canAttempt(41999));
    CHECK(bo.canAttempt(42000));
    bo.onAttemptStart(42000);
    bo.onConnected(42100);
    bo.tickOpen(78000);            // 35.9s nhung chua helloAcked -> khong reset!
    CHECK(bo.currentMs == 20000);
    bo.onDisconnect(78000);
    CHECK(bo.currentMs == 40000);

    // Lan 4: mo 101 + nhan hello ack + duy tri on dinh >= 30s -> reset ve 5000ms!
    bo.onAttemptStart(118000);
    bo.onConnected(118100);
    bo.onHelloAck(118200);
    bo.tickOpen(118100 + 29999);
    CHECK(bo.currentMs == 40000);  // thieu 1ms
    bo.tickOpen(118100 + 30000);
    CHECK(bo.currentMs == 5000);   // da on dinh -> reset ve base 5s!

    // Ngat sau khi da on dinh -> giu nguyen base 5s cho lan ket noi lai dau tien.
    bo.onDisconnect(160000);
    CHECK(bo.currentMs == 5000);
  }

  // 5. WaitingReply timeout -> sinh ban tin abort dung turn_id.
  {
    Fsm fsm;
    fsm.toIdle();
    CHECK(fsm.startRecord(Direction::ViToForeign, 1000));
    fsm.toWaiting(3000);
    CHECK(!fsm.waitTimedOut(3000 + cfg::kResultTimeoutMs, cfg::kResultTimeoutMs));
    CHECK(fsm.waitTimedOut(3000 + cfg::kResultTimeoutMs + 1, cfg::kResultTimeoutMs));
    const std::string abortMsg = proto::buildAbort("t1");
    CHECK(abortMsg == "{\"type\":\"abort\",\"turn_id\":\"t1\"}");
  }

  if (gFail) {
    std::printf("test_resilience: %d failure(s)\n", gFail);
    return 1;
  }
  std::printf("test_resilience: OK\n");
  return 0;
}
