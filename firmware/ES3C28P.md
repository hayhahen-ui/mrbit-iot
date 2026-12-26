# ES3C28P — firmware profile (chưa kiểm chứng bo thật)

> Trạng thái 25/12/2026: **chưa mua phần cứng, chưa nạp bo thật.** Tài liệu này
> ghi pinout theo tài liệu hãng + cách build/nạp + checklist khi có bo.
> Compile pass ≠ chạy được trên bo.

## Bo mạch

- LCDWIKI/QDtech **ES3C28P** (bản cảm ứng; ES3N28P không cảm ứng):
  ESP32-S3R8, flash QSPI 16MB, PSRAM octal (OPI) 8MB, WiFi 2.4GHz + BLE.
- TFT IPS 2.8" 240×320, driver **ILI9341V**, SPI 4 dây, RGB565.
- Cảm ứng điện dung **FT6336G**, I2C `0x38`.
- Audio: codec **ES8311** I2C `0x18`, mic MEMS analog, ampli FM8002E-class
  (1,5W/8Ω hoặc 2W/4Ω @5V), đầu loa ngoài.
- LED RGB WS2812B, khe microSD (SDIO 4-bit, firmware này chưa dùng),
  sạc LiPo + đo pin ADC, USB-C (native USB Serial/JTAG GPIO19/20).

## Pinout (nguồn: LCDWIKI CR2025-MI6890, bảng 2.1)

Nguồn chính: *ES3C28P&ES3N28P ESP-IDF Demo Instructions CR2025-MI6890*
(LCDWIKI) — https://www.lcdwiki.com/res/ES3C28P/2.8inch_ES3C28P_ES3N28P_ESP-IDF_Demo_Instructions.pdf
và trang sản phẩm https://www.lcdwiki.com/2.8inch_ESP32-S3_Display .
Đối chiếu thêm BSP cộng đồng `ngttai/esp32_s3_es3c28p` và các board
reference độc lập — khớp nhau ở mọi chân dưới đây. Một số issue cộng đồng
ghi nhãn I2S_DO/DI ngược nhau; firmware theo tài liệu hãng:
**I2S_DO = IO8 (ESP32 → codec), I2S_DI = IO6 (codec → ESP32)** — vẫn phải
xác nhận bằng đo mic/loa trên bo thật.

| Chức năng | GPIO | Ghi chú |
|---|---|---|
| Audio_EN (ampli) | 1 | **LOW = bật, HIGH = tắt** (fail-safe: boot/reset = HIGH) |
| I2S MCLK | 4 | 4,096 MHz = 256 × 16 kHz |
| I2S BCLK | 5 | |
| I2S DIN (mic → ESP32) | 6 | ES8311 ASDOUT |
| I2S WS/LRCK | 7 | |
| I2S DOUT (ESP32 → loa) | 8 | ES8311 DSDIN |
| BAT_ADC | 9 | ADC1_CH8, chia áp ~1/2 |
| TFT CS | 10 | active low |
| TFT MOSI | 11 | SPI2/FSPI |
| TFT SCK | 12 | |
| TFT MISO | 13 | |
| PTT A (Việt → dịch) | 14 | header Expand, INPUT_PULLUP, nút xuống GND |
| I2C SCL | 15 | ES8311 + FT6336G + header IIC |
| I2C SDA | 16 | |
| Touch INT | 17 | active low |
| Touch RST | 18 | active low |
| USB D−/D+ | 19/20 | native USB |
| PTT B (dịch → Việt) | 21 | header Expand, INPUT_PULLUP |
| SD CLK/CMD/D0/D1/D2/D3 | 38/40/39/41/48/47 | SDIO, chưa dùng |
| RGB LED WS2812B | 42 | |
| UART0 TX/RX | 43/44 | header serial |
| TFT BL | 45 | HIGH = sáng; strapping, chỉ lái sau boot |
| TFT DC/RS | 46 | HIGH = data; strapping, chỉ lái sau boot |
| BOOT | 0 | giữ khi cấp nguồn → download mode |
| TFT RST | EN/CHIP_PU | không có GPIO riêng; dùng SWRESET |
| **Cấm dùng** | **35/36/37** | Octal PSRAM N16R8 |
| Chân trống header Expand | 2, 3, 14, 21 | 14/21 dùng cho PTT ngoài |

## Kiến trúc firmware profile `es3c28p`

- Env PlatformIO riêng `es3c28p` (`-DMRBIT_BOARD_ES3C28P=1`), env cũ
  `esp32-s3-n16r8` (INMP441 + MAX98357A rời) giữ nguyên.
- **Audio:** một cổng I2S0 full-duplex chung MCLK/BCLK/WS, ESP32 master,
  ES8311 slave, 16 kHz, slot stereo 32-bit, data Philips 16-bit, mic lấy
  slot trái, loa nhân đôi L/R. Driver `firmware/src/es8311.cpp`: kiểm chip
  ID `0xFD=0x83, 0xFE=0x11`, chuỗi thanh ghi theo `esp_codec_dev` của
  Espressif (Apache-2.0), hệ số clock MCLK 256fs, volume reg `0x32`,
  mic digital gain reg `0x16` (mặc định 24 dB, `cfg::kEs8311MicGainDb`),
  DAC mute reg `0x31`.
- **Bán song công chống vọng:** thu → ampli tắt cứng (GPIO1 HIGH + DAC
  mute) trước khi mở mic; phát → đóng cổng mic (bỏ mẫu thu) trước khi bật
  ampli. Clock I2S chạy liên tục cho codec.
- **Fail-safe:** boot/reset/lỗi/timeout → GPIO1 HIGH (ampli tắt) + DAC
  mute; watchdog task 15s như bản cũ; không tự phát lại lượt cũ.
- **Màn hình:** driver ILI9341 tối thiểu tự chứa
  (`firmware/src/display_es3.cpp`, font 5×7 ASCII, inversion ON cho IPS,
  MADCTL `0x08` BGR dọc — **TODO xác nhận chiều/màu trên bo**). Hiển thị
  READY / LISTENING / TRANSLATING / PLAYING + bản dịch (ASCII bỏ dấu;
  tiếng Việt có dấu hiện thiếu dấu — TODO font Unicode khi có bo).
  Tắt bằng `-DMRBIT_DISPLAY=0`.
- **Cảm ứng PTT:** FT6336G reg `0x02` số điểm chạm, `0x03–0x06` tọa độ;
  chạm nửa trên = Việt → dịch, nửa dưới = dịch → Việt, giữ để nói.
  Nút cứng GPIO14/21 dùng song song. Tắt bằng `-DMRBIT_TOUCH_PTT=0`.
  **TODO bo thật:** trục tọa độ có thể hoán đổi/đảo theo MADCTL.
- **Mạng/bảo mật:** WSS mặc định `wss://mrbit-iot.onrender.com/ws/audio`,
  TLS verify bằng CA pin (`GATEWAY_CA_PEM` trong `secrets.h` hoặc
  LittleFS `/certs/gateway_ca.pem`), **không `setInsecure()`**, thiếu CA
  thì không mở WSS. Không API key cloud trên thiết bị; chỉ device token
  riêng từng máy.
- **Provisioning NVS:** namespace `mrbit`, khóa `wifi_ssid`, `wifi_pass`,
  `gw_url`, `device_id`, `device_token`; NVS thắng `secrets.h`. Nạp qua
  serial vật lý (USB trực tiếp): gửi từng dòng
  `prov_set wifi_ssid=<SSID>`, `prov_set wifi_pass=<pass>`,
  `prov_set device_token=<token>`, rồi `prov_reboot`. Log chỉ in độ dài,
  không in giá trị. CA pin vẫn qua `secrets.h`/LittleFS như bản cũ
  (TODO: provisioning CA qua serial khi có bo).

## Build

```bash
cd firmware
pio run -e es3c28p -j1        # máy RAM thấp dùng -j1
bash test/run_host_tests.sh   # host test, gồm test_board_es3c28p
```

Platform/framework ghim như env cũ: `espressif32@9.0.0`,
Arduino-ESP32 4.0.0 (xem `docs/references/VERSIONS.lock.md`).
Không thêm thư viện ngoài cho profile này.

## Bản nạp trên web

Từ trang chính chọn **Nạp firmware ES3C28P** (`/firmware`). Xem các bước
vận hành và kiểm tra tại `/guide`. Dùng cổng USB Serial/JTAG tích hợp
(303a:1001). Xác nhận nhãn bo trước khi nạp vì nhiều mẫu dùng cùng chip.

Để đóng gói lại từ thư mục gốc trên Ubuntu có PlatformIO Core 6.1.18 và
`ca-certificates`, chạy `python3 firmware/package_web.py`. Kiểm tra và commit
cả manifest và bốn tệp bin trong `web/es3c28p` khi cập nhật firmware.
Script dựng env `es3c28p` trong thư mục tạm, bỏ qua hai header cấu hình
cục bộ và ghim GTS Root R4 cho gateway. Kiểm tra lại CA khi chứng chỉ đổi.

Bản web dùng USB CDC 115200, xác nhận `MRBIT WEB?` rồi nhận JSON như
`provision.py`. Cả hồ sơ được ghi một lần vào NVS `mrbit-web/profile`.
Sau khi chuyển từ bản thủ công, nhập lại cấu hình. Nạp lại bản web giữ
phân vùng NVS. Cần bảo vệ bo và bản sao flash vì NVS mặc định chưa mã hóa.
Các lệnh `prov_set` và cấu hình CA thủ công áp dụng cho bản tự build bên dưới.

## Nạp qua USB-C (khi có bo)

1. Sao lưu firmware gốc nếu cần: `esptool.py --chip esp32s3 read_flash 0 0x1000000 backup.bin`
   (16MB; cần esptool + đúng cổng COM/tty).
2. Cắm USB-C, kiểm cổng serial xuất hiện (native USB Serial/JTAG).
3. Nạp: `pio run -e es3c28p -t upload` (PlatformIO tự reset qua USB).
   Nếu không vào được download mode: giữ **BOOT**, bấm **RESET** (hoặc
   cấp nguồn lại khi đang giữ BOOT), thả BOOT, nạp lại.
4. Mở serial monitor 115200: `pio device monitor -b 115200`.
5. Provisioning WiFi/token bằng lệnh `prov_set ...` + `prov_reboot`
   (mục trên), nạp CA pin trước khi kỳ vọng WSS kết nối.

## Serial log kỳ vọng (chưa có bo để đối chiếu)

```
[boot] board=ES3C28P mic=ES8311
[audio] ES8311 ready 16kHz MCLK 4.096MHz
[boot] secrets.h chua cau hinh (CHANGE_ME)        <- nếu chưa provisioning
[boot] thieu CA pin gateway (...)                  <- nếu chưa nạp CA
[ws] hello ok session=...
[turn] start id=t1 dir=vi_to_foreign
[turn] end id=t1 frames=...
[stt] ...
[translation] vi -> ko matched=1
[translated] ...
[turn] done
[fault] <ly_do>                                     <- khi lỗi, loa im
```

Nếu thấy `[es8311] chip ID .. != 83 11`: kiểm nguồn bo, địa chỉ I2C
(0x18 khi CE thấp), và MCLK đã chạy chưa.

## Checklist kiểm chứng bo thật (chưa làm — chờ mua bo)

- [ ] Xác nhận SKU ES3C28P (cảm ứng), flash 16MB + PSRAM 8MB OPI
      (serial boot log / esptool flash_id), codec ES8311 chip ID 83/11.
- [ ] Màn hình: chiều dọc/ngang, màu BGR/RGB, inversion, đèn nền GPIO45.
- [ ] Cảm ứng: tọa độ chạm 4 góc, nửa trên/dưới đúng vùng PTT, độ nhạy
      (bóc seal màn hình), INT/RST GPIO17/18.
- [ ] Mic: nói thử, mức thu (chỉnh `kEs8311MicGainDb`), nhiễu nền,
      slot trái đúng kênh, DIN GPIO6 đúng chiều.
- [ ] Loa: phát thử, volume `kEs8311Volume`, DOUT GPIO8 đúng chiều,
      ampli GPIO1 LOW bật/HIGH tắt, không bụp loa khi bật/tắt.
- [ ] Bán song công: đang phát thì mic không thu vọng; đang thu loa im.
- [ ] Nút PTT ngoài GPIO14/21 (header Expand 1,25mm, cần dây/GND).
- [ ] WiFi provisioning NVS + CA pin + WSS `mrbit-iot.onrender.com/ws/audio`
      kết nối, ping giữ sống, mất mạng → Fault im lặng, tự nối lại.
- [ ] Dịch hội thoại 2 chiều đủ 5 ngôn ngữ Việt/Anh/Hàn/Trung/Nga qua
      gateway `/ws/audio` trên bo thật.
- [ ] Pin: BAT_ADC GPIO9 đọc đúng điện áp, sạc LiPo, dòng tiêu thụ
      (màn + loa + sạc có thể vượt 500mA USB).
- [ ] Watchdog: treo thử → reset → boot im lặng, không tự phát.
- [ ] OTA/rollback: chưa làm trong profile này.

## Điểm chưa xác nhận vì chưa có bo

- Chiều màn hình/màu (MADCTL `0x08`), trục tọa độ cảm ứng.
- Chiều I2S DO/DI nếu lô Diymore khác tài liệu LCDWIKI.
- Mức mic gain/volume tối ưu, độ nhạy cảm ứng, chất lượng loa/mic.
- CA pin đúng chuỗi chứng chỉ của `mrbit-iot.onrender.com` tại thời điểm nạp.
- Giao thức `/ws/audio` (`hello`, `listen.start`/`stop`, `abort`, `stt`,
  `translation`, `tts`) đã kiểm thử E2E trên host giữa C/C++ firmware và Node
  gateway, nhưng vẫn cần kiểm chứng trên bo ESP32-S3 thật với mạng WiFi và
  Render cold-start thực tế.
