#pragma once
#include <cstdint>
// Debounce nut PTT (pullup, nhan = LOW). 1 lan nhan = 1 pressEvent, 1 lan nha = 1 releaseEvent.
// Header-only, host-testable.
struct PttDebouncer {
  uint32_t debounceMs = 25;

  void update(bool rawPressed, uint32_t nowMs) {
    if (rawPressed != lastRaw_) {
      lastRaw_ = rawPressed;
      lastChangeMs_ = nowMs;
      return;
    }
    if (lastRaw_ != stable_ && (nowMs - lastChangeMs_) >= debounceMs) {
      stable_ = lastRaw_;
      if (stable_) pressPending_ = true;
      else releasePending_ = true;
    }
  }
  bool consumePress() {
    const bool p = pressPending_;
    pressPending_ = false;
    return p;
  }
  bool consumeRelease() {
    const bool r = releasePending_;
    releasePending_ = false;
    return r;
  }
  bool isPressed() const { return stable_; }

 private:
  bool lastRaw_ = false;
  bool stable_ = false;
  bool pressPending_ = false;
  bool releasePending_ = false;
  uint32_t lastChangeMs_ = 0;
};
