#pragma once
#include <cstdint>

// TFT ILI9341V 240x320 SPI + cam ung FT6336G (I2C 0x38) cho ES3C28P.
// Driver toi thieu tu chua (khong them thu vien ngoai): hien trang thai +
// ban dich ASCII (bo dau), cham nua tren = Viet->dich, nua duoi = dich->Viet.
// TODO bo that: chieu MADCTL/mau BGR, truc toa do cam ung, do nhay.
class DisplayEs3 {
 public:
  bool begin();
  bool ready() const { return ready_; }
  // status: chuoi ASCII ngan; detail: ban dich (co the rong). Chi ve khi doi.
  void showStatus(const char* status, const char* detail, uint16_t color565);
  // Doc cam ung: tra -1 khong cham, 0 nua tren, 1 nua duoi.
  int pollTouchZone();

 private:
  void cmd(uint8_t c);
  void data8(uint8_t d);
  void fillRect(int x, int y, int w, int h, uint16_t color);
  void drawText(int x, int y, const char* text, uint8_t scale, uint16_t fg, uint16_t bg);
  bool ready_ = false;
  char lastStatus_[32] = {0};
  char lastDetail_[96] = {0};
};
