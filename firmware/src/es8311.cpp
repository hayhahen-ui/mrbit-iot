#include "es8311.h"

#if defined(ARDUINO_ARCH_ESP32)
#include <Arduino.h>
#include <Wire.h>

bool Es8311::writeReg(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(addr_);
  Wire.write(reg);
  Wire.write(val);
  return Wire.endTransmission() == 0;
}

uint8_t Es8311::readReg(uint8_t reg) {
  Wire.beginTransmission(addr_);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return 0xEE;
  if (Wire.requestFrom(static_cast<int>(addr_), 1) != 1) return 0xEE;
  return Wire.available() ? static_cast<uint8_t>(Wire.read()) : 0xEE;
}

bool Es8311::begin(int sda, int scl, uint8_t addr) {
  addr_ = addr;
  ready_ = false;
  Wire.begin(sda, scl, 400000);
  const uint8_t id1 = readReg(0xFD);
  const uint8_t id2 = readReg(0xFE);
  if (id1 != 0x83 || id2 != 0x11) {
    Serial.printf("[es8311] chip ID %02X %02X != 83 11 (addr 0x%02X)\n", id1, id2, addr_);
    return false;
  }
  bool ok = true;
  auto w = [&](uint8_t r, uint8_t v) { ok = writeReg(r, v) && ok; };
  // Reset + power on.
  w(0x00, 0x1F);
  delay(20);
  w(0x00, 0x00);
  w(0x00, 0x80);
  // Nguon analog/bias (esp_codec_dev; mac dinh de mot phan analog tat).
  w(0x45, 0x00);
  w(0x0B, 0x00);
  w(0x0C, 0x00);
  w(0x10, 0x1F);
  w(0x11, 0x7F);
  w(0x1B, 0x0A);
  // Clock: MCLK tu chan MCLK, bat tat ca clock, BCLK khong dao.
  w(0x01, 0x3F);
  w(0x06, readReg(0x06) & ~0x20);
  // He so clock {MCLK 4.096 MHz, fs 16 kHz, pre_div 1, mult 0, adc_div 1,
  // dac_div 1, fs 0, lrch 0x00, lrcl 0xFF, bclk_div 4, adc_osr 0x10, dac_osr 0x10}.
  w(0x02, readReg(0x02) & 0x07);
  w(0x03, 0x10);
  w(0x04, 0x10);
  w(0x05, 0x00);
  w(0x06, (readReg(0x06) & 0xE0) | (4 - 1));
  w(0x07, readReg(0x07) & 0xC0);
  w(0x08, 0xFF);
  // Format: slave, I2S Philips, 16-bit ca ADC lan DAC.
  w(0x00, readReg(0x00) & 0xBF);
  w(0x09, 3 << 2);
  w(0x0A, 3 << 2);
  // Bat analog, ADC, DAC, output driver.
  w(0x0D, 0x01);
  w(0x0E, 0x02);
  w(0x12, 0x00);
  w(0x13, 0x10);
  w(0x1C, 0x6A);  // ADC EQ bypass + DC offset cancel
  w(0x37, 0x08);  // DAC EQ bypass
  // Mic analog: ADC volume + PGA toi da; digital gain dat rieng bang setMicGainDb.
  w(0x17, 0xC8);
  w(0x14, 0x1A);
  // DAC mute san (fail-safe) cho den khi ampEnable(true) mo.
  dacMute(true);
  ready_ = ok;
  if (!ok) Serial.println("[es8311] ghi thanh ghi loi");
  return ready_;
}

void Es8311::setVolume(int percent) {
  if (percent < 0) percent = 0;
  if (percent > 100) percent = 100;
  writeReg(0x32, percent == 0 ? 0 : static_cast<uint8_t>(percent * 256 / 100 - 1));
}

void Es8311::setMicGainDb(int db) {
  if (db < 0) db = 0;
  if (db > 42) db = 42;
  const uint8_t step = static_cast<uint8_t>(db / 6);  // 0..7
  writeReg(0x16, (readReg(0x16) & 0xF8) | step);
}

void Es8311::dacMute(bool mute) {
  const uint8_t v = readReg(0x31);
  writeReg(0x31, mute ? static_cast<uint8_t>(v | 0x60) : static_cast<uint8_t>(v & ~0x60));
}

#else  // host stub
bool Es8311::begin(int, int, uint8_t) { return false; }
void Es8311::setVolume(int) {}
void Es8311::setMicGainDb(int) {}
void Es8311::dacMute(bool) {}
uint8_t Es8311::readReg(uint8_t) { return 0xEE; }
bool Es8311::writeReg(uint8_t, uint8_t) { return false; }
#endif
