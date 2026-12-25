#pragma once
#include <cstdint>

// Driver ES8311 (codec mono, I2C 0x18) cho ES3C28P.
// Chuoi thanh ghi theo driver esp_codec_dev/es8311 cua Espressif (Apache-2.0),
// he so clock cho MCLK = 256*fs, fs = 16 kHz, I2S Philips 16-bit, codec slave.
// Dieu kien: MCLK/BCLK/WS phai dang chay truoc khi goi begin().
// Chi bien dich tren target ESP32 (Wire); host build la stub tra false.
class Es8311 {
 public:
  // sda/scl: bus I2C dung chung FT6336G. Tra false neu khong thay chip ID 0x83/0x11.
  bool begin(int sda, int scl, uint8_t addr);
  bool ready() const { return ready_; }
  void setVolume(int percent);     // DAC volume 0..100 (reg 0x32)
  void setMicGainDb(int db);       // digital gain ADC 0..42 dB buoc 6 (reg 0x16)
  void dacMute(bool mute);         // reg 0x31 bit 0x60
  uint8_t readReg(uint8_t reg);
  bool writeReg(uint8_t reg, uint8_t val);

 private:
  uint8_t addr_ = 0x18;
  bool ready_ = false;
};
