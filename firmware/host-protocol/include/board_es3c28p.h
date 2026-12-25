#pragma once
/*
 * Pin map: ESP32-S3-ES3C28P (N16R8: 16 MB flash, 8 MB OPI PSRAM, 2.8" 240x320 TFT ILI9341V, FT6336G touch).
 *
 * Nguồn (nguồn duy nhất cho các chân dưới đây):
 *  [1] BSP ngttai/esp32_s3_es3c28p — include/bsp/esp32_s3_es3c28p.h
 *      (BSP_I2C_SCL/SDA, BSP_I2S_*, BSP_POWER_AMP_IO, BSP_LCD_*, BSP_LCD_TOUCH_*, BSP_BATTERY_VOLTAGE_CHANNEL)
 *  [2] Cùng repo — README.md mục "Pin Mapping" (bảng LCD / Touch / Audio / Other Peripherals)
 *  [3] Cùng repo — src/esp32_s3_es3c28p.c (bsp_i2c_init, bsp_audio_init, bsp_touch_new)
 *  [4] Espressif esp-bsp components/es8311/include/es8311.h (địa chỉ 0x18 khi CE thấp)
 *  [5] Espressif esp-bsp components/esp_lcd_touch_ft5x06 (FT6336G thuộc họ FT5x06, địa chỉ mặc định 0x38)
 *  [6] Brief v5/v6: codec ES8311 I2C SDA16/SCL15, I2S MCLK4 BCLK5 mic6 WS7 loa8, ampli GPIO1 LOW,
 *      đèn nền 45, pin 9, PTT bán song công GPIO14/21, cấm GPIO35/36/37.
 *
 * Chân chưa chắc chắn được đánh dấu TODO ngay tại dòng khai báo — không đoán.
 */

/* ---------- I2C (dùng chung ES8311 + FT6336G) — [1][2] ---------- */
#define BOARD_PIN_I2C_SCL        15   /* BSP_I2C_SCL [1] */
#define BOARD_PIN_I2C_SDA        16   /* BSP_I2C_SDA [1] */
#define BOARD_I2C_FREQ_HZ        100000
#define BOARD_ADDR_ES8311        0x18 /* [4]; TODO: xác nhận chân CE của ES8311 trên board vật lý (CE thấp = 0x18, cao = 0x19) */
#define BOARD_ADDR_FT6336G       0x38 /* [5]; TODO: xác nhận địa chỉ FT6336G trên board vật lý (I2C scan) */

/* ---------- I2S / Audio ES8311 — [1][3] ---------- */
#define BOARD_PIN_I2S_MCLK       4    /* BSP_I2S_MCLK [1] */
#define BOARD_PIN_I2S_BCLK       5    /* BSP_I2S_SCLK [1] */
#define BOARD_PIN_I2S_WS         7    /* BSP_I2S_LCLK [1] */
#define BOARD_PIN_I2S_MIC_DATA   6    /* BSP_I2S_DSIN = dữ liệu từ codec ADC (mic) [1]; brief "mic6" [6].
                                       * Lưu ý: bảng README [2] ghi DOUT=IO6, DIN=IO8 nhưng header [1] và brief [6]
                                       * ngược lại (DSIN=6, DOUT=8). Theo header + brief; TODO: đo/xác nhận trên board thật. */
#define BOARD_PIN_I2S_SPK_DATA   8    /* BSP_I2S_DOUT = dữ liệu ra codec DAC (loa) [1]; brief "loa8" [6] */
#define BOARD_PIN_AMP_EN         1    /* BSP_POWER_AMP_IO [1]; README [2]: "Amplifier enable (active low)" = kéo LOW để mở loa.
                                       * TODO: BSP sr[3] truyền pa_reverted=false cho esp_codec_dev (ngược với README);
                                       * kéo LOW theo brief [6] + README [2], cần đo trên board thật. */
#define BOARD_AMP_EN_ON_LEVEL    0    /* LOW = mở ampli (FM8002E) */
#define BOARD_AMP_EN_OFF_LEVEL   1    /* HIGH = tắt ampli */
#define BOARD_AUDIO_SAMPLE_RATE  16000 /* khớp gateway: PCM16 LE mono 16 kHz (server/ws-audio.js WS_AUDIO_SAMPLE_RATE) */
#define BOARD_AUDIO_MCLK_HZ      4096000 /* 256 * 16000, hệ số MCLK cho ES8311 [4] coeff_div 4096000/16000 */
#define BOARD_AUDIO_VOLUME       75    /* 0..100 */

/* ---------- LCD ILI9341V 240x320 (SPI, RST dùng chung chân EN của chip) — [1][2] ---------- */
#define BOARD_PIN_LCD_CS         10   /* BSP_LCD_CS [1] */
#define BOARD_PIN_LCD_DC         46   /* BSP_LCD_DC [1] (strapping pin — BSP cũng dùng vậy) */
#define BOARD_PIN_LCD_SCK        12   /* BSP_LCD_PCLK [1] */
#define BOARD_PIN_LCD_MOSI       11   /* BSP_LCD_MOSI [1] */
#define BOARD_PIN_LCD_MISO       13   /* BSP_LCD_MISO [1] */
#define BOARD_PIN_LCD_RST        -1   /* BSP_LCD_RST = NC, dùng chung RST với ESP32-S3 [1] */
#define BOARD_PIN_LCD_BL         45   /* BSP_LCD_BACKLIGHT [1]: HIGH = bật đèn nền, LOW = tắt */
#define BOARD_LCD_WIDTH          240
#define BOARD_LCD_HEIGHT         320
#define BOARD_LCD_SPI_HZ         40000000 /* BSP_LCD_PIXEL_CLOCK_HZ [1] */

/* ---------- Cảm ứng FT6336G — [1][2] ---------- */
#define BOARD_PIN_TOUCH_INT      17   /* BSP_LCD_TOUCH_INT [1] */
#define BOARD_PIN_TOUCH_RST      18   /* BSP_LCD_TOUCH_RST [1] */

/* ---------- Khác — [1][2] ---------- */
#define BOARD_PIN_BATTERY_ADC    9    /* BSP_BATTERY_VOLTAGE_CHANNEL = ADC1_CHANNEL_8 = GPIO9 [1]; chia áp 1/2 [2] */
#define BOARD_BATTERY_DIVIDER    2
#define BOARD_PIN_BOOT_BUTTON    0    /* BSP README BOOT IO0 [2] */
#define BOARD_PIN_RGB_LED        42   /* README [2] IO42 WS2812B — KHÔNG dùng: BSP_SD_SPI_CS cũng là 42 [1] (xung đột) */

/* ---------- PTT bán song công — [2] Expansion IO2/3/14/21 + brief [6] ---------- */
#define BOARD_PIN_PTT_A          14   /* brief [6]: PTT bán song công GPIO14/21; active LOW (nút nối GND).
                                       * TODO: xác nhận nút này là PTT cầm tay hay PTT gắn thân máy trên board thật. */
#define BOARD_PIN_PTT_B          21   /* brief [6]; active LOW. TODO: xác nhận vai trò với sơ đồ board thật. */
#define BOARD_PTT_ACTIVE_LEVEL   0    /* nối GND khi nhấn, dùng pull-up nội */

/* ---------- Chân cấm: GPIO35/36/37 thuộc OPI PSRAM 8 MB trên N16R8 ---------- */
#define MRBIT_PIN_FORBIDDEN(p) (((p) == 35) || ((p) == 36) || ((p) == 37))
#ifdef __cplusplus
#define MRBIT_STATIC_ASSERT(cond, msg) static_assert(cond, msg)
#else
#define MRBIT_STATIC_ASSERT(cond, msg) _Static_assert(cond, msg)
#endif

/* Biên dịch thất bại nếu bất kỳ chân nào chạm GPIO35/36/37 (OPI PSRAM 8 MB). */
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_I2C_SCL), "GPIO35/36/37 bi OPI PSRAM chiem: I2C_SCL");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_I2C_SDA), "GPIO35/36/37 bi OPI PSRAM chiem: I2C_SDA");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_I2S_MCLK), "GPIO35/36/37 bi OPI PSRAM chiem: I2S_MCLK");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_I2S_BCLK), "GPIO35/36/37 bi OPI PSRAM chiem: I2S_BCLK");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_I2S_WS), "GPIO35/36/37 bi OPI PSRAM chiem: I2S_WS");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_I2S_MIC_DATA), "GPIO35/36/37 bi OPI PSRAM chiem: I2S_MIC");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_I2S_SPK_DATA), "GPIO35/36/37 bi OPI PSRAM chiem: I2S_SPK");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_AMP_EN), "GPIO35/36/37 bi OPI PSRAM chiem: AMP_EN");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_LCD_CS), "GPIO35/36/37 bi OPI PSRAM chiem: LCD_CS");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_LCD_DC), "GPIO35/36/37 bi OPI PSRAM chiem: LCD_DC");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_LCD_SCK), "GPIO35/36/37 bi OPI PSRAM chiem: LCD_SCK");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_LCD_MOSI), "GPIO35/36/37 bi OPI PSRAM chiem: LCD_MOSI");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_LCD_MISO), "GPIO35/36/37 bi OPI PSRAM chiem: LCD_MISO");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_LCD_BL), "GPIO35/36/37 bi OPI PSRAM chiem: LCD_BL");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_TOUCH_INT), "GPIO35/36/37 bi OPI PSRAM chiem: TOUCH_INT");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_TOUCH_RST), "GPIO35/36/37 bi OPI PSRAM chiem: TOUCH_RST");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_BATTERY_ADC), "GPIO35/36/37 bi OPI PSRAM chiem: BATTERY_ADC");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_PTT_A), "GPIO35/36/37 bi OPI PSRAM chiem: PTT_A");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_PTT_B), "GPIO35/36/37 bi OPI PSRAM chiem: PTT_B");
MRBIT_STATIC_ASSERT(!MRBIT_PIN_FORBIDDEN(BOARD_PIN_RGB_LED), "GPIO35/36/37 bi OPI PSRAM chiem: RGB_LED");
