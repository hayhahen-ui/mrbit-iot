# Hướng dẫn nạp USB-C & Checklist kiểm tra bo thật ESP32-S3 ES3C28P

> **Trạng thái kiểm chứng:** Hiện **chưa có bo phần cứng ES3C28P thật** tại thời điểm phát hành bản firmware này. Không có kết quả nạp/chạy phần cứng nào được bịa đặt. Toàn bộ pinout được đối chiếu từ 2 nguồn gốc dưới đây và cần kiểm chứng từng mục theo checklist khi có bo.

---

## 1. Bảng Pinout đã xác minh từ nguồn gốc (0 sai lệch)

Hai nguồn sơ cấp đối chiếu khớp 100%:
1. **LCDWIKI Official Spec V1.0** (`ES3C28P&ES3N28P 产品规格书 V1.0`, mục 4.1 & 4.2, trang 8–10):
   https://www.lcdwiki.com/res/ES3C28P/ES3C28P_ES3N28P%E4%BA%A7%E5%93%81%E8%A7%84%E6%A0%BC%E4%B9%A6_V1.0.pdf
2. **ESP-BSP `ngttai/esp32_s3_es3c28p`** (`include/bsp/esp32_s3_es3c28p.h`):
   https://github.com/ngttai/esp32_s3_es3c28p/blob/main/include/bsp/esp32_s3_es3c28p.h

| Nhóm ngoại vi | Tín hiệu | GPIO | Ghi chú / Cực tính | Nguồn xác minh |
| --- | --- | --- | --- | --- |
| **I2C chung** | `I2C_SDA` / `I2C_SCL` | **16** / **15** | Dùng chung cho ES8311 (`0x18`), FT6336G (`0x38`), header I2C 4P | LCDWIKI p.9–10, BSP `BSP_I2C_*` |
| **Codec ES8311 (I2S)** | `MCLK` / `BCLK` / `DIN (Mic)` / `WS` / `DOUT (Loa)` | **4** / **5** / **6** / **7** / **8** | 16kHz, 16-bit, mono, 20ms = 640B/frame | LCDWIKI p.10, BSP `BSP_I2S_*` |
| **Ampli loa FM8002E** | `PA_EN` | **1** | **Active LOW** (`LOW` = bật loa, `HIGH` = mute/tắt) | LCDWIKI p.10 (`低电平使能`), BSP `BSP_POWER_AMP_IO` |
| **Màn hình ILI9341V** | `CS` / `MOSI` / `SCLK` / `MISO` / `DC` | **10** / **11** / **12** / **13** / **46** | SPI 4 dây, 240×320 IPS | LCDWIKI p.9, BSP `BSP_LCD_*` |
| **Màn hình Reset** | `TFT_RST` | **`-1` (`CHIP_PU`)** | Dùng chung chân reset với ESP32-S3; driver dùng SW reset | LCDWIKI p.9, BSP `BSP_LCD_RST (GPIO_NUM_NC)` |
| **Đèn nền TFT** | `TFT_BL` | **45** | Active HIGH (`HIGH` = sáng, `LOW` = tắt) | LCDWIKI p.9, BSP `BSP_LCD_BACKLIGHT` |
| **Cảm ứng FT6336G** | `TP_INT` / `TP_RST` | **17** / **18** | I2C `0x38` chung bus `SDA16/SCL15`; cả hai active LOW | LCDWIKI p.9, BSP `BSP_LCD_TOUCH_*` |
| **Đo pin ADC** | `BAT_ADC` | **9** | `ADC1_CH8`, cầu chia áp `×2` | LCDWIKI p.10, BSP `BSP_BATTERY_VOLTAGE_*` |
| **PTT bán song công** | `PTT_SELF` / `PTT_PARTNER` | **14** / **21** | Nằm trên header mở rộng 1.25mm 4P (`GPIO2, 3, 14, 21`), nối nút xuống GND | LCDWIKI p.8–9 (`扩展引脚`) |
| **USB-C Native** | `USB_D-` / `USB_D+` | **19** / **20** | USB CDC/JTAG tích hợp trên ESP32-S3 | LCDWIKI p.10 |
| **CẤM DÙNG** | OPI PSRAM | **35, 36, 37** | **Bị khóa cứng ở `static_assert` trong `board_es3c28p.h`** | ESP32-S3-N16R8 OPI PSRAM |

---

## 2. Hướng dẫn nạp firmware qua USB-C (`BOOT` / `RESET`)

### Chuẩn bị
- Cài PlatformIO Core (`pip install platformio`) hoặc extension PlatformIO trên VS Code.
- Dùng **cáp USB-C có dây dữ liệu** (không dùng cáp chỉ sạc).
- Trên Linux: thêm user vào nhóm `dialout` (`sudo usermod -aG dialout $USER`) để truy cập `/dev/ttyACM0`.

### Trình tự đưa bo vào chế độ nạp (USB Download Mode)
1. Cắm cáp USB-C từ máy tính vào cổng Type-C của bo `ES3C28P`.
2. **Giữ nút `BOOT` (`IO0`)**.
3. Trong lúc vẫn giữ `BOOT`, **bấm rồi thả nút `RESET` (`CHIP_PU`)**.
4. **Thả nút `BOOT`**. Máy tính sẽ nhận cổng USB Serial (`/dev/ttyACM0` trên Linux, `/dev/cu.usbmodem*` trên macOS, `COMx` trên Windows).

### Lệnh build & nạp
```bash
cd firmware
pio run -e es3c28p
pio run -e es3c28p -t upload
pio device monitor -e es3c28p -b 115200
```
5. Sau khi `esptool` báo `Hard resetting via RTS pin...` (hoặc đứng chờ), **bấm nút `RESET` 1 lần** để bo khởi động vào firmware mới.

---

## 3. Cấu hình WiFi & Device Token qua NVS (không hardcode secret)

Mở Serial Monitor (`115200 baud`, kết thúc dòng `LF` / `CRLF`) và gõ:
```text
help
set ssid <TEN_WIFI_2.4GHZ>
set pass <MAT_KHAU_WIFI>
set token <DEVICE_TOKEN_CUA_GATEWAY>
set ws_url wss://mrbit-iot.onrender.com/ws/audio
set lang en
status
reboot
```
- Tuyệt đối **không đưa API key OpenAI/Google/Groq lên bo** — mọi key cloud chỉ nằm trên server gateway.
- Lệnh `status` luôn che `wifi_pass` và `device_token` (`ab****yz`).

---

## 4. Checklist kiểm tra khi có bo ES3C28P thật

Đánh dấu từng bước theo đúng thứ tự:

- [ ] **1. Nguồn & Flash/PSRAM:** Bật Serial Monitor sau khi nhấn `RESET`, xác nhận log in `Flash: 16 MB | PSRAM: 8388608 bytes (OPI OK)`. Nếu báo `PSRAM: NOT FOUND`, kiểm tra lại `board_build.arduino.memory_type = qio_opi`.
- [ ] **2. Đèn nền & Màn hình ILI9341V:** Đèn nền `GPIO 45` sáng đều; chữ hiển thị đúng chiều dọc 240×320, không ngược màu/đảo trục. (Nếu bị đảo màu trên lô panel khác, kiểm tra `tft.invertDisplay(true)` trong `ui_display.cpp`.)
- [ ] **3. Cảm ứng FT6336G:** Log in `FT6336G capacitive touch detected on I2C 0x38`; bóc lớp seal bảo vệ màn hình rồi chạm nút `LANG (TOUCH)` góc dưới trái xem có đổi vòng `EN -> KO -> ZH -> RU` không.
- [ ] **4. Codec ES8311 & Ampli GPIO 1:** Log in `ES8311 detected on I2C 0x18`. Khi ở trạng thái `IDLE`, loa phải im tuyệt đối (không ù/pop, `GPIO 1 = HIGH`).
- [ ] **5. Pin ADC GPIO 9:** Kiểm tra giá trị điện áp góc trên phải màn hình (`~3.7V–4.2V` khi cắm pin Li-ion, khớp đồng hồ đo VOM trong sai số ±0.1V).
- [ ] **6. WiFi + Đồng bộ giờ NTP + TLS CA Verify:** Xác nhận log `[NTP] Clock sync: OK` và `[WSS] Connected (TLS CA verified, RFC6455 OK).`. Nếu báo lỗi TLS, kiểm tra lại đồng bộ NTP và chuỗi chứng chỉ hiện hành của `mrbit-iot.onrender.com` (`openssl s_client -connect mrbit-iot.onrender.com:443 -showcerts`).
- [ ] **7. Auth fail-closed:** Thử đặt sai `device_token` (`set token invalid`) → gateway phải từ chối `HTTP/1.1 401`. Đặt lại token đúng → kết nối thành công.
- [ ] **8. PTT bán song công (`GPIO 14` / `GPIO 21`):**
  - Nối nút nhấn tạm từ `GPIO 14` (và `GPIO 21`) xuống `GND` trên header mở rộng 1.25mm 4P.
  - Giữ `GPIO 14`, nói tiếng Việt 3–5 giây, thả tay → kiểm tra màn hình chuyển `TX: VI -> TGT` → `TRANSLATING` → hiện `STT` + `TRANSLATION` → `SPEAKING` và loa phát tiếng dịch (không bị hú vọng vì mic đã ngừng khi loa bật).
  - Giữ `GPIO 21`, nói ngôn ngữ đối tác, thả tay → kiểm tra chiều ngược `TGT -> VI`.
- [ ] **9. Chống phát TTS khi `matched:false`:** Thử trường hợp gateway trả `matched:false` → xác nhận màn hình báo `Unmatched (no TTS)` và ampli `GPIO 1` giữ mức `HIGH` (tuyệt đối không phát âm thanh).
