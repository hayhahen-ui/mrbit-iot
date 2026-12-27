#pragma once
#include <stdint.h>
#include <stddef.h>
#include <string.h>

namespace wsproto {
// Only a pong echoing the outstanding challenge proves both directions work.
class Heartbeat {
 public:
  void reset(uint32_t now) {
    since_ = now;
    pending_ = false;
  }
  bool due(uint32_t now, uint32_t interval) const {
    return !pending_ && now - since_ >= interval;
  }
  bool expired(uint32_t now, uint32_t timeout) const {
    return pending_ && now - since_ >= timeout;
  }
  void sent(uint32_t now, uint32_t challenge) {
    since_ = now;
    challenge_ = challenge;
    pending_ = true;
  }
  bool pong(const uint8_t* data, size_t size) {
    if (!pending_ || size != sizeof(challenge_) || memcmp(data, &challenge_, size)) return false;
    pending_ = false;
    return true;
  }

 private:
  uint32_t since_ = 0;
  uint32_t challenge_ = 0;
  bool pending_ = false;
};
}
