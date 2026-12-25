#include "display_es3.h"
#include "config.h"

#if defined(ARDUINO_ARCH_ESP32) && defined(MRBIT_BOARD_ES3C28P) && MRBIT_DISPLAY
#include <Arduino.h>
#include <SPI.h>
#include <Wire.h>
#include <cstring>

namespace {
SPIClass gSpi(FSPI);
constexpr int kW = 240, kH = 320;
constexpr uint16_t kBg = 0x0000, kFg = 0xFFFF;
#include "font5x7.inc"
}  // namespace

void DisplayEs3::cmd(uint8_t c) {
  digitalWrite(cfg::kTftDc, LOW);
  digitalWrite(cfg::kTftCs, LOW);
  gSpi.transfer(c);
  digitalWrite(cfg::kTftCs, HIGH);
}
void DisplayEs3::data8(uint8_t d) {
  digitalWrite(cfg::kTftDc, HIGH);
  digitalWrite(cfg::kTftCs, LOW);
  gSpi.transfer(d);
  digitalWrite(cfg::kTftCs, HIGH);
}

bool DisplayEs3::begin() {
  ready_ = false;
  pinMode(cfg::kTftCs, OUTPUT);
  pinMode(cfg::kTftDc, OUTPUT);
  pinMode(cfg::kTftBl, OUTPUT);
  digitalWrite(cfg::kTftCs, HIGH);
  digitalWrite(cfg::kTftBl, LOW);  // den nen tat den khi init xong
  // Cam ung: nha reset (RST active low), INT input pullup.
  pinMode(cfg::kTouchRst, OUTPUT);
  pinMode(cfg::kTouchInt, INPUT_PULLUP);
  digitalWrite(cfg::kTouchRst, LOW);
  delay(10);
  digitalWrite(cfg::kTouchRst, HIGH);
  delay(50);
  gSpi.begin(cfg::kTftSck, cfg::kTftMiso, cfg::kTftMosi, cfg::kTftCs);
  gSpi.beginTransaction(SPISettings(27000000, MSBFIRST, SPI_MODE0));
  // ILI9341 init chuan + inversion ON (IPS). TFT_RST noi EN nen dung SWRESET.
  cmd(0x01); delay(120);                    // SWRESET
  cmd(0x11); delay(120);                    // SLPOUT
  cmd(0x3A); data8(0x55);                   // COLMOD RGB565
  cmd(0x36); data8(0x08);                   // MADCTL BGR doc (TODO bo that)
  cmd(0x21);                                // INVON
  cmd(0xB1); data8(0x00); data8(0x18);      // frame rate
  cmd(0xB6); data8(0x08); data8(0x82); data8(0x27);  // display function
  cmd(0x29); delay(20);                     // DISPON
  gSpi.endTransaction();
  fillRect(0, 0, kW, kH, kBg);
  digitalWrite(cfg::kTftBl, HIGH);
  ready_ = true;
  lastStatus_[0] = 0;
  lastDetail_[0] = 0;
  showStatus("MRBIT IOT", "BOOT", 0x07FF);
  return true;
}

void DisplayEs3::fillRect(int x, int y, int w, int h, uint16_t color) {
  if (!ready_ && w != kW) return;
  if (x < 0 || y < 0 || x + w > kW || y + h > kH || w <= 0 || h <= 0) return;
  gSpi.beginTransaction(SPISettings(27000000, MSBFIRST, SPI_MODE0));
  cmd(0x2A);
  data8(x >> 8); data8(x & 0xFF); data8((x + w - 1) >> 8); data8((x + w - 1) & 0xFF);
  cmd(0x2B);
  data8(y >> 8); data8(y & 0xFF); data8((y + h - 1) >> 8); data8((y + h - 1) & 0xFF);
  cmd(0x2C);
  digitalWrite(cfg::kTftDc, HIGH);
  digitalWrite(cfg::kTftCs, LOW);
  const uint8_t hi = color >> 8, lo = color & 0xFF;
  for (int i = 0; i < w * h; ++i) {
    gSpi.transfer(hi);
    gSpi.transfer(lo);
  }
  digitalWrite(cfg::kTftCs, HIGH);
  gSpi.endTransaction();
}

void DisplayEs3::drawText(int x, int y, const char* text, uint8_t scale, uint16_t fg, uint16_t bg) {
  int cx = x, cy = y;
  for (const char* p = text; *p; ++p) {
    char c = *p;
    if (c >= 'a' && c <= 'z') c = static_cast<char>(c - 'a' + 'A');
    if (c == '\n' || cx + 6 * scale > kW) {
      cx = x;
      cy += 9 * scale;
      if (c == '\n') continue;
      if (cy + 7 * scale > kH) return;
    }
    const char* hit = strchr(kFontChars, c);
    const uint8_t* glyph = hit ? kFont[hit - kFontChars] : kFont[0];
    for (int row = 0; row < 7; ++row) {
      for (int col = 0; col < 5; ++col) {
        const bool on = (glyph[row] >> (4 - col)) & 1;
        fillRect(cx + col * scale, cy + row * scale, scale, scale, on ? fg : bg);
      }
    }
    cx += 6 * scale;
  }
}

void DisplayEs3::showStatus(const char* status, const char* detail, uint16_t color565) {
  if (!ready_) return;
  if (!status) status = "";
  if (!detail) detail = "";
  if (strcmp(status, lastStatus_) == 0 && strcmp(detail, lastDetail_) == 0) return;
  strncpy(lastStatus_, status, sizeof(lastStatus_) - 1);
  lastStatus_[sizeof(lastStatus_) - 1] = 0;
  strncpy(lastDetail_, detail, sizeof(lastDetail_) - 1);
  lastDetail_[sizeof(lastDetail_) - 1] = 0;
  fillRect(0, 0, kW, kH, kBg);
  fillRect(0, 0, kW, 64, color565);
  drawText(10, 18, status, 3, kBg, color565);
  drawText(10, 84, detail, 2, kFg, kBg);
  drawText(10, 268, "TOUCH TOP: VI >", 2, 0x07E0, kBg);
  drawText(10, 292, "TOUCH BOT: < VI", 2, 0xFFE0, kBg);
}

int DisplayEs3::pollTouchZone() {
#if MRBIT_TOUCH_PTT
  // FT6336G: reg 0x02 = so diem cham, 0x03..0x06 = X/Y diem 1.
  Wire.beginTransmission(cfg::kFt6336Addr);
  Wire.write(0x02);
  if (Wire.endTransmission(false) != 0) return -1;
  if (Wire.requestFrom(static_cast<int>(cfg::kFt6336Addr), 5) != 5) return -1;
  const uint8_t count = Wire.read() & 0x0F;
  const uint8_t xh = Wire.read(), xl = Wire.read(), yh = Wire.read(), yl = Wire.read();
  if (count == 0 || count > 2) return -1;
  const int x = ((xh & 0x0F) << 8) | xl;
  const int y = ((yh & 0x0F) << 8) | yl;
  (void)x;
  // TODO bo that: truc toa do co the hoan doi/dao theo MADCTL.
  return (y < kH / 2) ? 0 : 1;
#else
  return -1;
#endif
}

#else  // host / tat display: stub
bool DisplayEs3::begin() { return false; }
void DisplayEs3::showStatus(const char*, const char*, uint16_t) {}
int DisplayEs3::pollTouchZone() { return -1; }
void DisplayEs3::cmd(uint8_t) {}
void DisplayEs3::data8(uint8_t) {}
void DisplayEs3::fillRect(int, int, int, int, uint16_t) {}
void DisplayEs3::drawText(int, int, const char*, uint8_t, uint16_t, uint16_t) {}
#endif
