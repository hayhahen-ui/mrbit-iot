#include "pcm_proc.h"

#include <cstring>

namespace pcm {

Ring::Ring(int16_t* storage, size_t capacitySamples)
    : buf_(storage), capacity_(capacitySamples), mask_(capacitySamples - 1) {}

size_t Ring::write(const int16_t* src, size_t n) {
  if (!buf_ || !src) return 0;
  size_t want = n < space() ? n : space();
  for (size_t i = 0; i < want; ++i) {
    buf_[head_ & mask_] = src[i];
    head_ = (head_ + 1) & mask_;
  }
  count_ += want;
  return want;
}

size_t Ring::peek(int16_t* dst, size_t n) const {
  if (!buf_ || !dst) return 0;
  const size_t want = n < available() ? n : available();
  for (size_t i = 0; i < want; ++i) dst[i] = buf_[(tail_ + i) & mask_];
  return want;
}

void Ring::consume(size_t n) {
  if (n > available()) n = available();
  tail_ = (tail_ + n) & mask_;
  count_ -= n;
}

size_t Ring::read(int16_t* dst, size_t n) {
  const size_t samples = peek(dst, n);
  consume(samples);
  return samples;
}

size_t Framer::feed(const int16_t* in, size_t n, int16_t* out, size_t outFrames) {
  size_t frames = 0;
  size_t pos = 0;
  while (true) {
    if (leftover_ == kFrameSamples) {
      if (frames >= outFrames) break;  // giu nguyen carry cho lan sau, khong mat mau
      std::memcpy(out + frames * kFrameSamples, carry_, kFrameSamples * sizeof(int16_t));
      ++frames;
      leftover_ = 0;
      continue;
    }
    if (pos >= n) break;
    if (leftover_ == 0 && frames < outFrames && (n - pos) >= kFrameSamples) {
      std::memcpy(out + frames * kFrameSamples, in + pos, kFrameSamples * sizeof(int16_t));
      ++frames;
      pos += kFrameSamples;
      continue;
    }
    const size_t need = kFrameSamples - leftover_;
    const size_t take = (n - pos) < need ? (n - pos) : need;
    std::memcpy(carry_ + leftover_, in + pos, take * sizeof(int16_t));
    leftover_ += take;
    pos += take;
  }
  return frames;
}

bool Framer::flushPadded(int16_t* outFrame) {
  if (!outFrame || leftover_ == 0) return false;
  std::memcpy(outFrame, carry_, leftover_ * sizeof(int16_t));
  if (leftover_ < kFrameSamples) {
    std::memset(outFrame + leftover_, 0, (kFrameSamples - leftover_) * sizeof(int16_t));
  }
  leftover_ = 0;
  return true;
}

}  // namespace pcm
