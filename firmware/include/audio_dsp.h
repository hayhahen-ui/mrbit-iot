#pragma once
#include <cstddef>
#include <cstdint>

namespace dsp {

constexpr int16_t clampInt16(int32_t v) {
  return (v > 32767) ? static_cast<int16_t>(32767)
                     : ((v < -32768) ? static_cast<int16_t>(-32768) : static_cast<int16_t>(v));
}

// INMP441 xuat 24-bit signed nam trong khung 32-bit MSB-aligned.
// Dich phai 14 bit (+12 dB so voi >>16) va bao hoa tranh tran dau.
inline int16_t inmp441Raw32ToPcm16(int32_t raw32) {
  return clampInt16(raw32 >> 14);
}

// Bo loc thong cao bac 1 loai DC offset cua INMP441: y[n] = x[n] - x[n-1] + R * y[n-1]
// Voi R = 0.995 o 16 kHz -> tan so cat ~12.7 Hz, giu nguyen giong noi.
class DcBlocker {
 public:
  explicit DcBlocker(float r = 0.995f) : r_(r) {}

  void reset() {
    prevX_ = 0.0f;
    prevY_ = 0.0f;
  }

  int16_t processSample(int16_t sample) {
    const float x = static_cast<float>(sample);
    const float y = (x - prevX_) + r_ * prevY_;
    prevX_ = x;
    prevY_ = y;
    return clampInt16(static_cast<int32_t>(y));
  }

  void processBlock(int16_t* buf, size_t samples) {
    for (size_t i = 0; i < samples; ++i) buf[i] = processSample(buf[i]);
  }

 private:
  float r_;
  float prevX_ = 0.0f;
  float prevY_ = 0.0f;
};

}  // namespace dsp
