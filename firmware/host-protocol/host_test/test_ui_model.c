#include "harness.h"
#include "ui_model.h"

#include <string.h>

int main(void) {
  CHECK(ui_hit_test(120, 286) == UI_BTN_REPLAY);
  CHECK(ui_hit_test(UI_REPLAY_X0, UI_REPLAY_Y0) == UI_BTN_REPLAY);
  CHECK(ui_hit_test(UI_REPLAY_X1, UI_REPLAY_Y1) == UI_BTN_REPLAY);
  CHECK(ui_hit_test(UI_REPLAY_X0 - 1, 286) == UI_BTN_NONE);
  CHECK(ui_hit_test(120, UI_REPLAY_Y0 - 1) == UI_BTN_NONE);
  CHECK(ui_hit_test(120, 100) == UI_BTN_NONE);
  CHECK(UI_REPLAY_Y1 - UI_REPLAY_Y0 + 1 >= 44); /* vùng chạm đủ lớn */
  CHECK(UI_REPLAY_X1 - UI_REPLAY_X0 + 1 >= 200);

  char out[128];
  ui_utf8_to_ascii("Xin chào, đây là tiếng Việt!", out, sizeof(out));
  CHECK_STR(out, "Xin chao, day la tieng Viet!");
  ui_utf8_to_ascii("ĐƯỜNG ẤP ỦNG", out, sizeof(out));
  CHECK_STR(out, "DUONG AP UNG");
  ui_utf8_to_ascii("Hello", out, sizeof(out));
  CHECK_STR(out, "Hello");
  ui_utf8_to_ascii("안녕하세요", out, sizeof(out));
  CHECK_STR(out, "?????");
  ui_utf8_to_ascii("Привет", out, sizeof(out));
  CHECK_STR(out, "??????");
  ui_utf8_to_ascii("a\xC3\xA9", out, 3);
  CHECK_STR(out, "ae"); /* cap 3: 1 ký tự + '\0' -> cắt còn "ae" */
  ui_utf8_to_ascii("a\xC3\xA9", out, 2);
  CHECK_STR(out, "a");

  CHECK(ui_battery_percent(3000) == 0);
  CHECK(ui_battery_percent(3200) == 0);
  CHECK(ui_battery_percent(3700) == 50);
  CHECK(ui_battery_percent(4200) == 100);
  CHECK(ui_battery_percent(4500) == 100);
  CHECK(ui_battery_mv_from_adc(1850, 2) == 3700);
  CHECK(ui_battery_mv_from_adc(3000, 1) == 3000);
  return harness_summary("test_ui_model");
}
