#include "heartbeat.h"
#include <cassert>
#include <cstdio>

int main() {
  wsproto::Heartbeat link;
  link.reset(UINT32_MAX - 10);
  assert(!link.due(3, 15));
  assert(link.due(4, 15));
  uint32_t nonce = 42;
  auto bytes = reinterpret_cast<const uint8_t*>(&nonce);
  link.sent(4, nonce);
  assert(!link.pong(bytes, 3));
  nonce++;
  assert(!link.pong(bytes, 4));
  assert(!link.due(19, 15));
  assert(!link.expired(33, 30));
  assert(link.expired(34, 30));
  link.reset(35);
  assert(!link.expired(100, 30));
  link.sent(100, nonce);
  assert(link.pong(bytes, 4));
  assert(!link.pong(bytes, 4));
  assert(!link.expired(130, 30));
  puts("heartbeat OK");
}
