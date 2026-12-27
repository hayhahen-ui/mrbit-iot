#include <cassert>
#include <cstdio>
#include "link_probe.h"

int main() {
  LinkProbe probe;
  probe.reset(0xfffffff0u);
  assert(!probe.due(3, 20));
  assert(probe.due(4, 20));
  const auto* ping = probe.start(4, 0xabcd1234);
  const uint8_t wrong[LinkProbe::kSize] = {};
  assert(!probe.pong(wrong, sizeof(wrong)));
  assert(!probe.pong(ping, 0));
  assert(!probe.due(24, 20));
  assert(!probe.expired(33, 30));
  assert(probe.expired(34, 30));
  assert(probe.pong(ping, LinkProbe::kSize));
  assert(!probe.pong(ping, LinkProbe::kSize));
  assert(!probe.expired(80, 30));
  probe.start(0xfffffff0u, 1);
  assert(probe.expired(14, 30));
  probe.reset(20);
  assert(!probe.expired(100, 30));
  std::puts("test_link_probe: OK");
}
