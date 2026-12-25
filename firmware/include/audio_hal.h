#pragma once
#include <cstddef>
#include <cstdint>
#include "config.h"

// HAL I2S cho ESP32-S3 N16R8 (driver/i2s_std.h, chi bien dich tren target):
//  - I2S0 RX: mic INMP441/SPH0645, 16 kHz, slot 32-bit, mono, slot trai (L/R hoac SEL = GND).
//  - I2S1 TX: MAX98357A, 16 kHz, slot 16-bit, mono phat ca 2 slot.
// Fail-safe: amp OFF (SD_MODE LOW = shutdown + TX channel disable) khi begin() va moi khi loi.
// Moi ham goi tu loop task; khong co state chia se voi ISR.
class AudioHal {
 public:
  static AudioHal& instance();
  bool begin(cfg::MicType mic);
  // Mic: doc DMA -> PCM16 -> rx ring.
  size_t pumpMic();
  size_t micRead(int16_t* dst, size_t maxSamples);
  size_t micQueued() const;
  void micEnable(bool on);
  bool micEnabled() const { return micOn_; }
  // Amp: chi nhan/ghi du lieu khi ampEnable(true).
  void ampEnable(bool on);
  bool ampEnabled() const { return ampOn_; }
  size_t ampPush(const int16_t* src, size_t n);
  size_t ampPump();
  size_t ampQueued() const;
  size_t ampSpace() const;
  size_t micDropped() const { return micDropped_; }
  size_t ampDropped() const { return ampDropped_; }
  cfg::MicType micType() const { return mic_; }
  bool ready() const { return ready_; }

 private:
  AudioHal() = default;
  bool beginMic_();
  bool beginAmp_();
  size_t readDmaPcm16_(int16_t* dst, size_t maxSamples);
  cfg::MicType mic_ = cfg::MicType::Inmp441;
  bool ready_ = false;
  bool micOn_ = false;
  bool ampOn_ = false;
  size_t micDropped_ = 0;
  size_t ampDropped_ = 0;
};
