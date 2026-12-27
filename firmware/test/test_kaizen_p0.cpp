#include <cassert>
#include <cstdio>
#include <vector>

#include "kaizen_p0.h"
#include "ota.h"

int main() {
  // 1) Dead-link detection: silent stream 15s trips once, doubles threshold; idle silent does not trip; valid frame resets streak.
  {
    kaizen::DeadLinkDetector dl(15000);
    dl.startStreaming(1000);
    assert(!dl.poll(15999));
    assert(dl.poll(16000));   // trips once at 15s (1x)
    assert(!dl.poll(16001));  // does not re-trip immediately
    assert(dl.streak() == 1);
    assert(dl.currentThresholdMs() == 30000);  // doubled to 30s (2x)
    assert(!dl.poll(45999));
    assert(dl.poll(46000));   // trips at +30s
    assert(dl.streak() == 2);
    assert(dl.currentThresholdMs() == 60000);  // 4x
    dl.onValidFrame(46500);
    assert(dl.streak() == 0);
    assert(dl.currentThresholdMs() == 15000);  // reset to 1x
    dl.stopStreaming();
    assert(!dl.poll(1000000));  // idle silent never trips
  }

  // 2) Fatal vs retryable + jitter: 401 three times stops completely; 503 retries with backoff + jitter.
  {
    kaizen::RetryPolicy rp;
    rp.onResult(503, 100, 250);
    assert(rp.canRetry());
    assert(rp.nextDelayMs() == 1250);
    rp.onResult(401, 200, 0);
    assert(rp.canRetry());
    rp.onResult(401, 300, 0);
    assert(rp.canRetry());
    rp.onResult(401, 400, 0);
    assert(!rp.canRetry());
    assert(rp.stopped());
  }

  // 3) Funnel telemetry: wifi_ok -> dns_ok -> tls_ok -> ws_upgrade -> hello_ack -> first_audio -> first_transcript -> first_tts
  {
    kaizen::FunnelTelemetry ft;
    ft.record(kaizen::FunnelStage::kWifiOk, 10);
    ft.record(kaizen::FunnelStage::kDnsOk, 20);
    ft.record(kaizen::FunnelStage::kTlsOk, 30);
    ft.record(kaizen::FunnelStage::kWsUpgrade, 40);
    ft.record(kaizen::FunnelStage::kHelloAck, 50);
    ft.record(kaizen::FunnelStage::kFirstAudio, 60);
    ft.record(kaizen::FunnelStage::kFirstTranscript, 70);
    ft.record(kaizen::FunnelStage::kFirstTts, 80);
    assert(ft.journal().size() == 8);
    assert(ft.hasStage(kaizen::FunnelStage::kFirstTts));
  }

  // 5) Typestate fail-closed: only enters Streaming after auth + hello_ack.
  {
    kaizen::SessionTypestate fsm;
    assert(!fsm.enterStreaming());
    fsm.onAuthOk();
    assert(!fsm.enterStreaming());
    fsm.onHelloAck();
    assert(fsm.enterStreaming());
    assert(fsm.canStream());
    fsm.onFatal();
    assert(!fsm.canStream());
    assert(!fsm.enterStreaming());
  }

  // 6) Reserve-before-use + validate-readback anti-rollback OTA A/B: corrupt/downgrade rejected without overwriting good slot.
  {
    kaizen::OtaAbManager ab(5, kaizen::Slot::kA);
    assert(!ab.beginUpdate(5, "n1"));  // same version (downgrade/replay) rejected
    assert(!ab.beginUpdate(4, "n2"));  // older version rejected
    assert(ab.beginUpdate(6, "n3"));
    assert(ab.hasReserved());
    assert(!ab.commitUpdate(false));   // corrupt readback -> abort, keep A v5
    assert(ab.activeSlot() == kaizen::Slot::kA);
    assert(ab.activeVersion() == 5);
    assert(!ab.beginUpdate(6, "n3"));  // reused nonce rejected
    assert(ab.beginUpdate(6, "n4"));
    assert(ab.commitUpdate(true));
    assert(ab.activeSlot() == kaizen::Slot::kB);
    assert(ab.activeVersion() == 6);
  }

  // 7) Hard-capped queue: drop with counter, flush cleanly on session change.
  {
    kaizen::BoundedQueue q(2);
    assert(q.push({1}));
    assert(q.push({2}));
    assert(!q.push({3}));
    assert(q.droppedCount() == 1);
    q.onSessionChange();
    assert(q.size() == 0);
  }

  // 4/OTA URL & SHA256 sanity
  {
    ota::HttpsUrl parsed;
    assert(ota::parseHttpsUrl("http://example.com/fw.bin", &parsed) != ota::Error::Ok);
    assert(ota::parseHttpsUrl("https://example.com/fw.bin", &parsed) == ota::Error::Ok);
  }

  std::printf("test_kaizen_p0: OK\n");
  return 0;
}
