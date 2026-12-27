#pragma once
#include <cstddef>
#include <cstdint>
#include <string>
#include <cstring>

namespace wsproto {
// WS/TLS authenticates the gateway. CRC-32/ISO-HDLC binds a receipt to the
// contiguous PCM prefix actually sent in this turn. A pong is not a receipt.
class StreamGuard {
 public:
  static constexpr uint32_t kDeadline = 14000;
  static constexpr unsigned kStride = 100;

  void start(const std::string& id, uint32_t now, bool receipts = true) {
    receipts_ = receipts;
    clear();
    id_ = id;
    last_ = now;
  }
  void clear() {
    id_.clear();
    sent_ = accepted_ = 0;
    crc_ = 0xffffffffu;
    replying_ = playing_ = false;
  }
  bool active() const { return !id_.empty(); }
  bool expired(uint32_t now) const { return active() && (receipts_ || replying_) && uint32_t(now - last_) >= kDeadline; }

  void sent(const uint8_t* pcm, size_t len) {
    if (!receipts_ || !active() || replying_ || !pcm || len != 640) return;
    for (size_t i = 0; i < len; ++i) {
      crc_ ^= pcm[i];
      for (int j = 0; j < 8; ++j)
        crc_ = (crc_ >> 1) ^ ((0u - (crc_ & 1u)) & 0xedb88320u);
    }
    if (++sent_ % kStride == 0) checkpoints_[(sent_ / kStride) % kSlots] = ~crc_;
  }

  // Only the canonical opt-in v6 receipt is accepted. No duplicate JSON keys,
  // trailing bytes, stale/out-of-window checkpoints or unauthenticated renewals.
  bool receipt(const std::string& wire, bool ready, uint32_t now) {
    if (!receipts_ || !ready || !active() || replying_ || expired(now) || wire.size() > 160) return false;
    const unsigned end = sent_ / kStride;
    for (unsigned i = end; i > accepted_ && end - i < kSlots; --i) {
      if (wire == "{\"type\":\"pcm_ack\",\"turn_id\":\"" + id_ +
                  "\",\"seq\":" + std::to_string(i * kStride) +
                  ",\"crc32\":" + std::to_string(checkpoints_[i % kSlots]) + "}") {
        last_ = now;
        accepted_ = i;
        return true;
      }
    }
    return false;
  }

  void waiting(uint32_t now) {
    if (!active() || replying_ || expired(now)) return;
    // Only a legacy gateway without PCM receipts needs a new clock at stop.
    if (!receipts_) last_ = now;
    replying_ = true;
  }
  // The caller has already checked TLS, turn id, language and protocol phase.
  void reply(uint32_t now, bool playing) {
    if (active() && replying_ && !expired(now)) {
      last_ = now;
      playing_ = playing;
    }
  }
  void playedFrame(uint32_t now) {
    if (playing_ && !expired(now)) last_ = now;
  }

 private:
  static constexpr unsigned kSlots = 8;
  uint32_t checkpoints_[kSlots] = {};
  uint32_t crc_ = 0xffffffffu, last_ = 0;
  unsigned sent_ = 0, accepted_ = 0;
  bool receipts_ = true, replying_ = false, playing_ = false;
  std::string id_;
};

// Read cuts in TLS may fall between the two bytes of one sample. Publish only
// an intact gateway frame. A discarded prefix cannot reappear in a later turn.
template <size_t Bytes>
class IncomingPcm {
 public:
  bool begin(uint64_t length) {
    used_ = 0;
    accepting_ = length == Bytes;
    return accepting_;
  }
  void append(const uint8_t* p, size_t n) {
    if (!accepting_ || n > Bytes - used_) return discard();
    std::memcpy(data_ + used_, p, n);
    used_ += n;
  }
  void discard() { accepting_ = false; }
  const uint8_t* take() {
    if (!accepting_ || used_ != Bytes) return nullptr;
    discard();
    return data_;
  }

 private:
  uint8_t data_[Bytes]{};
  size_t used_ = 0;
  bool accepting_ = false;
};
}  // namespace wsproto
