#include "harness.h"
#include "board_es3c28p.h"

int main(void) {
  /* Sự tồn tại của file này đã chứng minh các _Static_assert trong board_es3c28p.h biên dịch được. */
  const int pins[] = {
      BOARD_PIN_I2C_SCL,   BOARD_PIN_I2C_SDA,     BOARD_PIN_I2S_MCLK,  BOARD_PIN_I2S_BCLK,
      BOARD_PIN_I2S_WS,    BOARD_PIN_I2S_MIC_DATA, BOARD_PIN_I2S_SPK_DATA, BOARD_PIN_AMP_EN,
      BOARD_PIN_LCD_CS,    BOARD_PIN_LCD_DC,      BOARD_PIN_LCD_SCK,   BOARD_PIN_LCD_MOSI,
      BOARD_PIN_LCD_MISO,  BOARD_PIN_LCD_BL,      BOARD_PIN_TOUCH_INT, BOARD_PIN_TOUCH_RST,
      BOARD_PIN_BATTERY_ADC, BOARD_PIN_PTT_A,     BOARD_PIN_PTT_B,
  };
  const int n = (int)(sizeof(pins) / sizeof(pins[0]));
  for (int i = 0; i < n; i++) {
    CHECK(pins[i] >= 0 && pins[i] <= 48);
    CHECK(!(pins[i] == 35 || pins[i] == 36 || pins[i] == 37));
    for (int j = i + 1; j < n; j++) {
      if (pins[i] == pins[j]) {
        fprintf(stderr, "duplicate pin GPIO%d at %d/%d\n", pins[i], i, j);
        g_fails++;
      }
    }
  }
  /* Hằng số khớp gateway / brief. */
  CHECK(BOARD_AUDIO_SAMPLE_RATE == 16000);
  CHECK(BOARD_PIN_AMP_EN == 1 && BOARD_AMP_EN_ON_LEVEL == 0);
  CHECK(BOARD_PIN_LCD_BL == 45);
  CHECK(BOARD_PIN_BATTERY_ADC == 9);
  CHECK(BOARD_PIN_PTT_A == 14 && BOARD_PIN_PTT_B == 21);
  CHECK(BOARD_PIN_TOUCH_INT == 17 && BOARD_PIN_TOUCH_RST == 18);
  CHECK(BOARD_LCD_WIDTH == 240 && BOARD_LCD_HEIGHT == 320);
  CHECK(BOARD_ADDR_ES8311 == 0x18 && BOARD_ADDR_FT6336G == 0x38);
  return harness_summary("test_board_pins");
}
