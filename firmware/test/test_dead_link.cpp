#include <cassert>
#include <cstdio>

#include "dead_link.h"

int main() {
  // 1) Silent stream 12-15s: trips once at 15s, doubles up to 16x, valid frame resets streak, idle never trips.
  {
    wsproto::DeadLinkDetector dl(15000);
    assert(!dl.poll(20000));  // idle silent never trips
    dl.startStreaming(1000);
    assert(!dl.poll(15999));
    assert(dl.poll(16000));   // trips once at 15s (1x)
    assert(!dl.poll(16001));  // does not re-trip immediately
    assert(dl.streak() == 1);
    assert(dl.currentThresholdMs() == 30000);  // 2x
    assert(!dl.poll(45999));
    assert(dl.poll(46000));   // 2x
    assert(dl.streak() == 2);
    assert(dl.currentThresholdMs() == 60000);  // 4x
    assert(dl.poll(106000));  // 4x
    assert(dl.streak() == 3);
    assert(dl.currentThresholdMs() == 120000); // 8x
    assert(dl.poll(226000));  // 8x
    assert(dl.streak() == 4);
    assert(dl.currentThresholdMs() == 240000); // 16x max
    assert(dl.poll(466000));  // 16x
    assert(dl.streak() == 4); // capped at 16x
    dl.onValidFrame(466500);
    assert(dl.streak() == 0);
    assert(dl.currentThresholdMs() == 15000);
    dl.stopStreaming();
    assert(!dl.poll(1000000));  // idle silent never trips
  }

  // 2) SessionReplayQueue: drops with counter when full, flushes cleanly on session change.
  {
    wsproto::SessionReplayQueue q(2);
    assert(q.push({1}));
    assert(q.push({2}));
    assert(!q.push({3}));
    assert(q.droppedCount() == 1);
    q.onSessionChange();
    assert(q.size() == 0);
  }

  std::printf("test_dead_link: OK\n");
  return 0;
}
