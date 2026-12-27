#pragma once
#include <cstddef>
#include <cstdint>
#include <cstring>

// A single in-flight WebSocket ping. Application traffic and unsolicited pongs
// cannot extend the deadline. Unsigned elapsed time supports millis() rollover.
class LinkProbe {
 public:
  void reset(uint32_t now) { sentAt_ = now; pending_ = false; }
  bool due(uint32_t now, uint32_t interval) const {
    return !pending_ && uint32_t(now - sentAt_) >= interval;
  }
  const uint8_t* start(uint32_t now, uint32_t challenge) {
    std::memcpy(payload_, &challenge, sizeof(payload_));
    sentAt_ = now;
    pending_ = true;
    return payload_;
  }
  bool expired(uint32_t now, uint32_t timeout) const {
    return pending_ && uint32_t(now - sentAt_) >= timeout;
  }
  bool pong(const uint8_t* payload, size_t size) {
    if (!pending_ || !payload || size != sizeof(payload_) ||
        std::memcmp(payload, payload_, sizeof(payload_)) != 0) return false;
    pending_ = false;
    return true;
  }
  static constexpr size_t kSize = sizeof(uint32_t);
 private:
  uint8_t payload_[kSize] = {};
  uint32_t sentAt_ = 0;
  bool pending_ = false;
};
