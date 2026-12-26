# ES3C28P · PoC scanner LTE chỉ thu

**Kết luận.** Ưu tiên LTE B1. B7 có thể thử bằng mẫu đối chứng, nhưng chưa có cơ sở chọn làm mục tiêu hiện trường ở Việt Nam. Firmware thử nghiệm chạy bộ nhận dạng PSS trên mẫu I/Q đã chuẩn bị qua USB. Build đã qua trên VM. Chưa kiểm tra bo thật và chưa đo RF.

Base GitHub đã xác nhận là **8fa044371e4266bf4a1388803230c2d6c8f04542** của hayhahen-ui/mrbit-iot. Tham chiếu [NoModem @ 9d2c0de44b8a285ef93622aacff0a7deec94aa25](https://github.com/jonathanmuller/NoModem/tree/9d2c0de44b8a285ef93622aacff0a7deec94aa25).

## B1 và B7 ở Việt Nam

| LTE FDD | Downlink và EARFCN | Đánh giá |
| --- | --- | --- |
| B1 | 2110–2170 MHz, EARFCN 0–599 | Viettel công bố kế hoạch triển khai 4G 2100 MHz năm 2019 ở 15 địa bàn lớn. Ưu tiên kiểm tra B1, xác nhận công nghệ, kênh và mức thu tại vị trí thử hiện nay. |
| B7 | 2620–2690 MHz, EARFCN 2750–3449 | NoModem công bố đã thu B7. Việt Nam quy hoạch 2500–2690 MHz thành hai khối **TDD** 2500–2600 và 2600–2690 MHz. Kết quả đấu giá của Viettel gọi khối 2500–2600 MHz là **B1** theo tên khối. Kết quả đó xác nhận phân bổ TDD, còn sự hiện diện của LTE B7 FDD tại điểm đo chưa được xác nhận. |

Nguồn: [3GPP TS 36.101, bảng 5.7.3-1](https://www.etsi.org/deliver/etsi_ts/136100_136199/136101/18.13.00_60/ts_136101v181300p.pdf) · [Hải Phòng, thông tin 4G 2100 MHz](https://thanhphohaiphong.gov.vn/viettel-tang-toc-do-4g-hon-15-lan.html) · [Thông tư 18/2020/TT-BTTTT](https://mst.gov.vn/van-ban-phap-luat/14563.htm) · [Cục Tần số về TDD](https://rfd.gov.vn/tin-tuc/pages/the-gioi-vo-tuyen.aspx?ItemID=3136) · [kết quả đấu giá Viettel](https://rfd.gov.vn/tin-tuc/pages/hoat-dong-su-kien.aspx?ItemID=3196).

NoModem báo đã thử SDR trên ESP32-S3-WROOM-1U và thu LTE B1/B3/B7, với khoảng chỉnh tần thực nghiệm ~1840–2780 MHz. ES3C28P dùng ESP32-S3R8, flash QSPI 16 MB, PSRAM octal 8 MB và USB Serial/JTAG trên GPIO19/20. Datasheet Espressif đặc tả RF Wi-Fi 2,4 GHz. Độ nhạy ở B1/B7 trên bo thật phụ thuộc anten/mạch RF của lô bo, sai lệch tinh thể và nhiễu từ LCD/USB. Tín hiệu NR hoặc TDD xuất hiện trong dải B7 cần được phân loại bằng đầu thu đối chứng. [NoModem, Bands và Limitations](https://github.com/jonathanmuller/NoModem/blob/9d2c0de44b8a285ef93622aacff0a7deec94aa25/README.md) · [LCDWIKI](https://www.lcdwiki.com/2.8inch_ESP32-S3_Display) · [Espressif](https://documentation.espressif.com/esp32-s3-wroom-1_wroom-1u_datasheet_en.pdf)

## Kiến trúc và kiểm soát TX

**Build hiện tại.** Dự án ESP-IDF riêng. USB → bản ghi mẫu có EARFCN → xác thực dải B1/B7 → tương quan PSS → kết quả USB. Danh sách nguồn app chỉ gồm lớp USB và phân tích mẫu. CMake dùng minimal build, tắt component manager và từ chối các component radio/mạng đã liệt kê. Trước khi tạo ảnh app, build kiểm ELF và chặn các tiền tố ký hiệu radio, TX, PRACH và attach đã liệt kê. Cấu hình dùng flash DIO 16 MB và RAM nội. App và bootloader không link archive Wi-Fi/BLE/PHY SDR. Ảnh lab tách khỏi luồng nạp web của sản phẩm.

NoModem tách app `cell_scan`, nhưng ở SHA này component `esp_sdr` vẫn biên dịch nguồn TX. Kiểm tra sau link upstream tìm tiền tố DAC/TX của SDR và ghi rõ `force_txon_mode` còn trong thư viện RF do chung object. Đường RX cũng gọi `esp_phy_enable`. Để đáp ứng yêu cầu compile-out TX cho bản chạy RF thật, cần tách nguồn RX ở cấp build, xét archive và đường gọi của PHY, rồi đo phát xạ lúc boot, reset, lỗi, khởi tạo và đổi tần. [Build upstream](https://github.com/jonathanmuller/NoModem/tree/9d2c0de44b8a285ef93622aacff0a7deec94aa25/apps/cell_scan) · [Component SDR upstream](https://github.com/jonathanmuller/NoModem/tree/9d2c0de44b8a285ef93622aacff0a7deec94aa25/components/common/esp_sdr)

**Giai đoạn RF đề xuất.** Dùng đầu thu độc lập để lấy mẫu downlink broadcast và làm đối chứng. Chuỗi xử lý tối thiểu là RX I/Q → hiệu chỉnh clock và CFO → tìm thời điểm PSS → SSS lấy PCI → PBCH/MIB xác nhận kênh. Giữ USB làm đầu ra cục bộ. Chỉ tiến tới RF tích hợp nếu có backend RX độc lập về nguồn, giấy phép rõ ràng và kết quả audit lẫn đo cho thấy đường khởi tạo RX không phát. Loại khỏi build nguồn và thư viện thực hiện TX/DAC, Wi-Fi/BLE, PRACH, RRC/NAS, SIM, AT modem. Áp dụng danh sách nguồn/archive được phép, kiểm tra cả bootloader, map, disassembly và cấu hình PHY. Đo phát xạ đối chiếu nền bàn test và nền bo.

**Định dạng replay.** Một dòng CSV bắt đầu bằng EARFCN downlink do bên cung cấp mẫu gán, theo sau bởi 62 cặp số nguyên I/Q 16 bit từ các bin FFT đã căn thời gian/tần số, theo thứ tự −31…−1, +1…+31, bỏ DC. Kết thúc bằng LF hoặc CRLF. Ngưỡng 0,80 là ngưỡng thử trên fixture cho điểm tương quan chuẩn hóa bình phương. PSS chỉ nhận dạng \(N_{ID}^{(2)}\), một phần của PCI. Cần SSS/PBCH và đối chứng để xác nhận cell và công nghệ. Bản replay chưa căn FFT thời gian thực, xác định nhà mạng hoặc đo độ phủ. [3GPP TS 36.211, §6.11](https://www.etsi.org/deliver/etsi_ts/136200_136299/136211/18.00.02_60/ts_136211v180002p.pdf)

## Build và test trên bo thật

Chạy ở thư mục PoC bằng **ESP-IDF 5.5.2**. Dùng build sạch cho mỗi bộ kết quả nghiệm thu.

~~~sh
python3 test.py -v
cc -std=c11 -Wall -Wextra -Werror -pedantic -O2 host.c main/replay.c -lm -o /tmp/lte-replay
python3 test.py --fixtures | /tmp/lte-replay
idf.py build
idf.py size
~~~

Build VM dùng [espressif/idf:v5.5.2](https://hub.docker.com/r/espressif/idf) với mạng tắt, digest `sha256:05cbfc42ed2e987b8026722c15bf1d8523d3e4fd1b4ac04d2e4056f5e0918b99`. App thử nghiệm 186.976 byte trên phân vùng 1 MiB. Kiểm tra ELF cho qua app chính và chặn tệp đối chứng Xtensa chứa ký hiệu radio giả. Cả hai map đã được so với danh sách archive RF/mạng. Sáu nhóm test replay, bảy bộ test firmware host và 183 test Node của repo đã qua. ASan/UBSan trên parser host chạy qua 5.000 buffer ngẫu nhiên có phân tách dòng và 1.500 bản ghi fixture.

1. **Chuẩn bị.** Dùng riêng bo lab ES3C28P, xác nhận SKU, flash 16 MB và cổng USB Serial/JTAG. Xác nhận có firmware gốc đúng bo để khôi phục và lưu cấu hình cần giữ theo quy trình nội bộ. Bản thử ghi bootloader, partition table và app. Bàn test không nối modem, SIM hay đường phát RF. [Checklist ES3C28P](https://github.com/hayhahen-ui/mrbit-iot/blob/8fa044371e4266bf4a1388803230c2d6c8f04542/docs/ES3C28P_FLASH_CHECKLIST.md)
2. **Kiểm tra rồi nạp.** Lưu SHA nguồn, digest toolchain, cấu hình, SHA-256 bootloader/partition/app, output kiểm tra ELF và cả hai map. Kiểm tra archive radio vắng mặt trong app lẫn bootloader. Sau khi xác nhận cổng, nạp bằng `idf.py -p <cổng-USB-native> flash`. Nếu cần vào ROM download mode, giữ BOOT khi reset. Dùng một terminal serial USB để chạy replay.
3. **Xác nhận USB.** Sinh mẫu bằng `python3 test.py --fixtures`. Gửi từng dòng kèm LF và chờ phản hồi rồi mới gửi tiếp. So với kết quả bên dưới. Gửi thêm dòng lỗi `300,1,2` và gửi lại dòng B1. Kỳ vọng `INVALID` rồi ứng viên B1, không reboot. Lặp 10 lượt, gồm cold boot, reset và rút/cắm USB. Kiểm tra thêm mẫu thật đã thu ngoài bo khi có.
4. **Đo trước bước thực địa.** Đo nền trong hộp chắn với USB qua feedthrough, rồi đo khi boot/reset, USB idle và gửi fixture liên tục. Lưu dải quan sát, RBW, noise floor, thiết bị đo. Bao phủ DL/UL mục tiêu và 2,4 GHz. Lặp cả lúc hiệu chỉnh và đổi kênh nếu có backend RF sau này. Dùng capture B7 có nguồn gốc rõ hoặc mẫu số offline. Toàn bộ kế hoạch giữ điều kiện không phát sóng.
5. **B1 hiện trường khi đủ điều kiện.** Dùng đầu thu đối chứng xác nhận B1 FDD, ghi UTC, vị trí xấp xỉ, kênh, mức tín hiệu/SNR và loại anten. Đối chiếu PCI/EARFCN và MIB của backend RF thử nghiệm trước khi ghi “thấy cell”. Chỉ thu broadcast. Không có bước attach Viettel. Với B7, chỉ khảo sát khi có đầu thu độc lập xác nhận B7 FDD đúng điểm đo.

~~~text
REPLAY B1 2140000 kHz PSS_CANDIDATE NID2=0 score=1.0000
REPLAY B7 2655000 kHz PSS_CANDIDATE NID2=2 score=1.0000
REPLAY B1 2140000 kHz NO_MATCH
~~~

## Tiêu chí dừng

- **Dừng ngay và ngắt nguồn bo** nếu thấy dấu hiệu phát RF ngoài baseline hoặc phát hiện đường khởi tạo có thể phát, Wi-Fi/BLE, DAC/TX, PRACH hay attach lọt vào build. Dừng trước khi chạy backend RF nếu thiết bị đo chưa đủ để xác nhận điều kiện phát xạ đã định.
- **Dừng trước bước nạp** nếu sai SKU, thiếu đường khôi phục, thiếu map/ELF hoặc không truy được nguồn và giấy phép của thành phần được link.
- **Replay chưa đạt** nếu bất kỳ lượt nào trong 10 lượt cho sai kết quả, mất phản hồi USB hoặc reset. Ghi lỗi theo SHA và chạy lại cùng fixture trên host để đối chiếu.
- **Dừng đầu tư RF tích hợp** nếu đầu thu chuẩn xác nhận B1 tại hai điểm mà backend thử đạt dưới 8/10 lượt mỗi điểm khớp PCI/EARFCN và giải mã MIB trong 180 giây mỗi lượt. Đây là ngưỡng PoC đề xuất. Nếu điểm đo thiếu B1 đối chứng, tiếp tục replay và ghi thực địa là chưa kiểm chứng.
- **Dừng B7 hiện trường** nếu thiếu đối chứng B7 FDD. Giữ test B7 offline cho raster và PSS.

## Audit giấy phép

| Thành phần tham chiếu | Khai báo upstream và phạm vi sử dụng |
| --- | --- |
| NoModem | GNU AGPL v3 ở `LICENSE`, mã dự án AGPL-3.0-or-later. Đọc kiến trúc và cấu hình để đánh giá. |
| srsRAN 4G | AGPL-3.0, pin `cc8f48a`. Có header vendored và mã dẫn xuất trong PHY. Loại khỏi build. |
| ESPARGOS esp-sdr qua esp-sdr-zephyr | Bảng tune vendored GPL-3.0, pin `1fe5535`. Component port GPL-3.0-or-later. Loại source và bảng tune khỏi build. |
| esp-dsp | Apache-2.0, pin `3c8ac0f`, FFT kernel. PoC dùng libm và không vendor phần này. |
| onomondo-uicc | GPL-3.0, pin `74886dc`. Một số file Milenage/AES dẫn xuất có thêm lựa chọn BSD-3-Clause theo header. Loại khỏi build. |
| PoC | C và Python dựa trên công thức 3GPP, API ESP-IDF. Không nhập mã NoModem hay các thành phần vendored nêu trên. ESP-IDF 5.5.2 là phụ thuộc build. Khi phân phối ảnh, ghi nhận license/notice theo đúng danh sách component và từng archive đi kèm SDK. |

Nguồn: [LICENSE NoModem](https://github.com/jonathanmuller/NoModem/blob/9d2c0de44b8a285ef93622aacff0a7deec94aa25/LICENSE) · [third_party README và UPSTREAM](https://github.com/jonathanmuller/NoModem/tree/9d2c0de44b8a285ef93622aacff0a7deec94aa25/third_party) · [ESP-IDF](https://github.com/espressif/esp-idf/tree/v5.5.2) · [GNU AGPL, §§5, 6, 13](https://www.gnu.org/licenses/agpl-3.0.html).

Nếu sau này phân phối một bản lab dùng mã NoModem, cần xác định phạm vi Corresponding Source, cung cấp nguồn và hướng dẫn build theo điều khoản phân phối, giữ notices và xét §13 nếu người dùng tương tác qua mạng với bản sửa. Project riêng giúp kiểm soát phát hành độc lập. Nghĩa vụ của chương trình kết hợp vẫn phụ thuộc mã được link và cách phân phối. Cần đối chiếu điều khoản của từng archive PHY SDK trước khi phát hành ảnh có chúng. Audit này dựa trên khai báo của upstream tại commit đã ghim và phạm vi dự án PoC.

## So với module 4G rời và chi phí

| Phương án | Mục tiêu | Chi phí và đánh đổi |
| --- | --- | --- |
| ES3C28P replay | Nghiệm thu PSS và USB bằng mẫu có sẵn. | Không phát sinh mua linh kiện, SIM hoặc gói cước trong phiên. Cần bo và cáp USB khi chạy bench. Thu mẫu thật và đo phát xạ có thể cần mượn/thuê thiết bị. |
| Đầu thu rời | Khảo sát thụ động, lấy capture và đối chứng. | Cần đầu thu phủ DL B1/B7, anten tương ứng, máy lưu mẫu và có thể cần bàn RF. Chưa có báo giá thiết bị đo. |
| Module LTE Cat 1, ví dụ SIMCom A7672E | Kết nối IP cho sản phẩm. SKU E công bố hỗ trợ LTE FDD B1/B7 và UART/USB. | A7672E-FASE trần tham khảo **654.300 ₫/cái** ở mức 1–9, chưa VAT. Cộng anten, nguồn, SIM/cước, giao tiếp mức logic, PCB hoặc kit và chi phí tích hợp. Modem có đường phát và có thể tự tìm mạng, phù hợp bài toán kết nối riêng sau khi có phạm vi test tương ứng. |

Nguồn: [SIMCom A7672 Series](https://www.simcom.com/product/A7672.html) · [JLC Việt Nam, A7672E-FASE](https://jlc.com.vn/linh-kien/rf-modules/a7672e-fase-simcom-wireless-solutions/).
