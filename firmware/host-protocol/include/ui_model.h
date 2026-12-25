#pragma once
#include <stddef.h>
#include <stdint.h>

/* Mô hình UI thuần C cho màn 240x320 (ILI9341V) + cảm ứng FT6336G.
 * Bố cục (xoay dọc 240x320):
 *   y   0.. 26  thanh trạng thái
 *   y  30..142  bản gốc (STT)
 *   y 146..252  bản dịch
 *   y 258..314  nút "Nghe lại bản dịch" (224x56, chạm lớn)
 */

#define UI_WIDTH 240
#define UI_HEIGHT 320
#define UI_REPLAY_X0 8
#define UI_REPLAY_Y0 258
#define UI_REPLAY_X1 232
#define UI_REPLAY_Y1 314

typedef enum {
  UI_BTN_NONE = 0,
  UI_BTN_REPLAY = 1
} ui_button_t;

ui_button_t ui_hit_test(int x, int y);

/* Đổi chữ có dấu (vi/ko/zh/ru…) sang ASCII gần đúng để vẽ bằng font 5x7; ký tự ngoài bảng thành '?'. */
void ui_utf8_to_ascii(const char *in, char *out, size_t cap);

/* Ước lượng pin % từ điện áp pin (mV, đã nhân lại hệ số chia áp 1/2): 3.2 V = 0%, 4.2 V = 100%, kẹp 0..100. */
int ui_battery_percent(int millivolts);

/* Đổi mV đọc từ ADC (0..~3.1 V tại chân) sang mV pin với chia áp BOARD_BATTERY_DIVIDER. */
int ui_battery_mv_from_adc(int adc_mv, int divider);
