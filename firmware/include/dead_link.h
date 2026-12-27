#pragma once
#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <vector>

namespace wsproto {

// Dead-link detection for active audio stream:
// - Silent stream for 12-15s (default 15000ms) trips once and doubles threshold up to 16x.
// - Only valid CRC/auth frames reset the timer and streak.
// - Idle (not streaming) never trips.
class DeadLinkDetector {
 public:
  explicit DeadLinkDetector(uint32_t baseTimeoutMs = 15000)
      : baseTimeoutMs_(std::max<uint32_t>(12000, std::min<uint32_t>(15000, baseTimeoutMs))) {}

  void startStreaming(uint64_t nowMs) {
    streaming_ = true;
    lastValidMs_ = nowMs;
  }

  void stopStreaming() {
    streaming_ = false;
  }

  void onValidFrame(uint64_t nowMs) {
    lastValidMs_ = nowMs;
    streak_ = 0;
  }

  uint32_t currentThresholdMs() const {
    const uint32_t mult = 1u << std::min<uint32_t>(streak_, 4u);  // 1x..16x
    return baseTimeoutMs_ * mult;
  }

  bool poll(uint64_t nowMs) {
    if (!streaming_ || nowMs < lastValidMs_) return false;
    if (nowMs - lastValidMs_ >= currentThresholdMs()) {
      if (streak_ < 4) ++streak_;
      lastValidMs_ = nowMs;
      return true;
    }
    return false;
  }

  bool isStreaming() const { return streaming_; }
  uint32_t streak() const { return streak_; }

 private:
  uint32_t baseTimeoutMs_;
  bool streaming_ = false;
  uint64_t lastValidMs_ = 0;
  uint32_t streak_ = 0;
};

// Bounded replay queue that flushes cleanly on session change/reconnect.
class SessionReplayQueue {
 public:
  explicit SessionReplayQueue(size_t capacity = 32) : capacity_(std::max<size_t>(1, capacity)) {}

  bool push(std::vector<uint8_t> item) {
    if (items_.size() >= capacity_) {
      ++dropped_;
      return false;
    }
    items_.push_back(std::move(item));
    return true;
  }

  bool pop(std::vector<uint8_t>& out) {
    if (items_.empty()) return false;
    out = std::move(items_.front());
    items_.erase(items_.begin());
    return true;
  }

  void onSessionChange() {
    items_.clear();
  }

  size_t size() const { return items_.size(); }
  uint64_t droppedCount() const { return dropped_; }

 private:
  size_t capacity_;
  std::vector<std::vector<uint8_t>> items_;
  uint64_t dropped_ = 0;
};

}  // namespace wsproto
