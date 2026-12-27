#include <cassert>
#include <cstdio>
#include <string>
#include "kaizen_policy.h"
#include "ota_plan.h"
#include "ws_protocol.h"

struct Store {
  uint32_t value = 4;
  bool failRead = false, failWrite = false, discardWrite = false;
  unsigned attempts = 0;
  bool read(uint32_t& out) { out = value; return !failRead; }
  bool reserve(uint32_t proposed) {
    ++attempts;
    if (failWrite) return false;
    if (!discardWrite) value = proposed;
    return true;
  }
};
int main() {
  using namespace kaizen;
  assert(upgradeFailure(401) == Failure::Fatal && upgradeFailure(426) == Failure::Fatal);
  assert(upgradeFailure(429) == Failure::Retryable && upgradeFailure(503) == Failure::Retryable);
  wsproto::ReconnectBackoff backoff;
  backoff.init(5000, 60000, 30000);
  backoff.onAttemptStart(50);
  backoff.onConnectFail(500, 2500);
  assert(backoff.delayMs == 7500 && !backoff.canAttempt(7999) && backoff.canAttempt(8000));
  for (uint32_t entropy : {0u, 99u, 59999u, 0xffffffffu}) {
    assert(jitter(60000, entropy) >= 45000 && jitter(60000, entropy) <= 60000);
  }

  RejectQueue<std::string, 2> queue;
  std::string item;
  assert(queue.push("a") && queue.push("b") && !queue.push("reject"));
  assert(queue.pop(item) && item == "a");
  assert(queue.push("c") && queue.pop(item) && item == "b");
  assert(queue.pop(item) && item == "c" && !queue.pop(item));
  queue.push("d"); queue.clear(); assert(!queue.pop(item));

  PlaybackGate playback;
  assert(!playback.start(true, true));
  playback.confirmTranslation(false, true);
  assert(!playback.start(true, true));
  playback.confirmTranslation(true, false);
  assert(!playback.start(true, true));
  playback.confirmTranslation(true, true);
  assert(!playback.start(true, false) && playback.start(true, true) && !playback.start(true, true));
  playback.reset(); assert(!playback.start(true, true));

  Store store;
  const uint8_t manifest[kOtaPlanBytes] = {'M','R','O','1',0,0,0,5,0,0,0,32};
  const auto valid = [](const uint8_t*, size_t) { return true; };
  const auto invalid = [](const uint8_t*, size_t) { return false; };
  unsigned staged = 0, finalized = 0;
  const auto stage = [&](const OtaPlan& p) { ++staged; return p.size == 32; };
  const auto badDigest = [](const OtaPlan&) { return false; };
  const auto finalize = [&](const OtaPlan& p) { ++finalized; return store.value == p.version; };
  assert(!applyOtaPlan(manifest, sizeof(manifest) - 1, 4, store, valid, stage, finalize));
  assert(!applyOtaPlan(manifest, sizeof(manifest), 4, store, invalid, stage, finalize));
  assert(!applyOtaPlan(manifest, sizeof(manifest), 4, store, valid, badDigest, finalize));
  assert(staged == 0 && finalized == 0 && store.attempts == 0);
  store.failRead = true;
  assert(!applyOtaPlan(manifest, sizeof(manifest), 4, store, valid, stage, finalize));
  store.failRead = false; store.failWrite = true;
  assert(!applyOtaPlan(manifest, sizeof(manifest), 4, store, valid, stage, finalize));
  store.failWrite = false; store.discardWrite = true;
  assert(!applyOtaPlan(manifest, sizeof(manifest), 4, store, valid, stage, finalize));
  assert(finalized == 0);
  store.discardWrite = false;
  assert(applyOtaPlan(manifest, sizeof(manifest), 4, store, valid, stage, finalize));
  assert(store.value == 5 && finalized == 1);
  assert(!applyOtaPlan(manifest, sizeof(manifest), 4, store, valid, stage, finalize));
  assert(finalized == 1 && staged == 3);
  std::puts("test_kaizen_policy: OK");
}
