#pragma once
#include <cstddef>
#include <cstdint>
// Xu ly mau PCM thuan C++ (khong include Arduino): bien dich + test tren host.
// Format luong: PCM16 signed little-endian, 16 kHz, mono, frame 20 ms = 320 mau = 640 byte.

namespace pcm {
constexpr size_t kSampleRate = 16000;
constexpr size_t kFrameMs = 20;
constexpr size_t kFrameSamples = kSampleRate * kFrameMs / 1000;  // 320
constexpr size_t kFrameBytes = kFrameSamples * sizeof(int16_t);  // 640

// DMA I2S 32-bit -> PCM16. Ca hai mic deu MSB-can le trai trong slot 32-bit:
//  - INMP441 (TDK InvenSense, datasheet INMP441 "I2S Interface"): 24-bit valid o [31:8].
//  - SPH0645 (Knowles, datasheet SPH0645LM4H): 18-bit valid o [31:14] (LSB=0),
//    nen lay top 16 bit giong INMP441 la duoc PCM16 (kiem lai tren board that).
inline int16_t raw32ToPcm16(uint32_t raw) {
  return static_cast<int16_t>(raw >> 16);
}

// Ring buffer SPSC (1 producer/1 consumer), capacity power-of-two.
class Ring {
 public:
  Ring(int16_t* storage, size_t capacitySamples);
  size_t write(const int16_t* src, size_t n);  // tra ve so mau ghi duoc (day -> bo phan du)
  size_t read(int16_t* dst, size_t n);         // tra ve so mau doc duoc
  // DMA writes may be partial: remove only samples accepted by driver (Devin).
  size_t peek(int16_t* dst, size_t n) const;
  void consume(size_t n);
  size_t available() const { return count_; }
  size_t space() const { return capacity_ - count_; }
  size_t capacity() const { return capacity_; }
  bool empty() const { return count_ == 0; }
  void reset() {
    head_ = 0;
    tail_ = 0;
    count_ = 0;
  }
 private:
  int16_t* buf_ = nullptr;
  size_t capacity_ = 0;
  size_t mask_ = 0;
  volatile size_t head_ = 0;  // index ghi ke tiep
  volatile size_t tail_ = 0;  // index doc ke tiep
  volatile size_t count_ = 0;
};

// Gom mau le thanh dung frame kFrameSamples (20 ms), giu phan du cho lan sau,
// va cho phep pad 0 frame cuoi cung khi ket thuc luot thu (endTurn).
class Framer {
 public:
  // `in` co `n` mau; ghi toi da `outFrames` frame day du vao `out`; tra ve so frame.
  size_t feed(const int16_t* in, size_t n, int16_t* out, size_t outFrames);
  // Neu con mau le (1..kFrameSamples), chep ra `outFrame` va dem 0 cho du kFrameSamples mau.
  bool flushPadded(int16_t* outFrame);
  size_t pending() const { return leftover_; }
  void reset() { leftover_ = 0; }
 private:
  size_t leftover_ = 0;
  int16_t carry_[kFrameSamples] = {0};
};

// Xa het DMA -> ring buffer -> framer, pad frame cuoi bang 0 va gui len WSS
// TRUOC khi goi disableMic() (micEnable(false)). Tra ve false neu sendFrame loi.
template <typename PumpDmaFn, typename ReadRingFn, typename QueuedFn,
          typename SendFrameFn, typename DisableMicFn>
bool drainAndFlushTurn(Framer& framer,
                       size_t maxTotalFrames,
                       size_t& framesSent,
                       PumpDmaFn&& pumpDma,
                       ReadRingFn&& readRing,
                       QueuedFn&& ringQueued,
                       SendFrameFn&& sendFrame,
                       DisableMicFn&& disableMic,
                       int maxDmaPumps = 16) {
  int16_t stage[kFrameSamples];
  int16_t out[kFrameSamples];

  for (int pass = 0; pass < maxDmaPumps && framesSent < maxTotalFrames; ++pass) {
    const size_t pumped = pumpDma();
    while (ringQueued() > 0 && framesSent < maxTotalFrames) {
      const size_t avail = ringQueued();
      const size_t want = avail < kFrameSamples ? avail : kFrameSamples;
      const size_t got = readRing(stage, want);
      if (got == 0) break;
      const size_t produced = framer.feed(stage, got, out, 1);
      if (produced > 0) {
        if (!sendFrame(out)) {
          disableMic();
          framer.reset();
          return false;
        }
        ++framesSent;
      }
    }
    if (pumped == 0) break;
  }

  while (ringQueued() > 0 && framesSent < maxTotalFrames) {
    const size_t got = readRing(stage, kFrameSamples);
    if (got == 0) break;
    const size_t produced = framer.feed(stage, got, out, 1);
    if (produced > 0) {
      if (!sendFrame(out)) {
        disableMic();
        framer.reset();
        return false;
      }
      ++framesSent;
    }
  }

  if (framesSent < maxTotalFrames && framer.flushPadded(out)) {
    if (!sendFrame(out)) {
      disableMic();
      framer.reset();
      return false;
    }
    ++framesSent;
  }

  disableMic();
  framer.reset();
  return true;
}


// Send whole frames from mic ring; drain pads final partial frame (Devin graft).
template <typename Mic, typename Send, typename FeedWatchdog>
bool sendFrames(Mic& mic, uint32_t& sent, unsigned limit, bool drain, Send send, FeedWatchdog feed) {
  for (unsigned i = 0; sent < limit && (drain || i < 3); ++i) {
    const size_t available = mic.micQueued();
    if (!available || (!drain && available < kFrameSamples)) break;
    feed();
    int16_t frame[kFrameSamples] = {};
    if (!mic.micRead(frame, kFrameSamples)) break;
    if (!send(reinterpret_cast<const uint8_t*>(frame), kFrameBytes)) return false;
    ++sent;
  }
  return true;
}
}  // namespace pcm
