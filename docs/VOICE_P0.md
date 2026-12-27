# Voice P0 cho gateway, PWA và ES3C28P

## Phân biệt các trường hợp mất tín hiệu

| Tình huống | Cách xử lý |
|---|---|
| Đang thu, thiết bị chỉ gửi ping | Gateway hủy sau `WS_PCM_IDLE_MS` (mặc định 15.000 ms). Khung PCM hợp lệ, kể cả toàn số 0, làm mới hạn. |
| Gateway còn giữ TCP nhưng lượt trên thiết bị không tiến triển | Firmware kiểm tra mỗi vòng lặp. Sau 14 giây thiếu tiến triển thì đóng phiên và thử lại với backoff. Socket rảnh vẫn dùng heartbeat. |
| Không có âm thanh mới để ghi lên Deepgram | Gửi KeepAlive sau lần ghi gần nhất (mặc định 4 giây). KeepAlive không xác nhận nhà cung cấp đã nhận toàn bộ PCM. |
| Đã stop và Deepgram im lặng | Chờ trong ngân sách ASR và hạn toàn lượt, mặc định tối đa 2,5 giây cho finish. Nếu có khóa Groq thì dành một phần ngân sách cho WAV đầy đủ. |

Thiết bị v6 thêm `"pcm_ack":1` và `boot_id` ngẫu nhiên 32 ký tự hex thường vào hello. Khi gateway xác nhận khả năng này, mỗi 100 khung trọn vẹn sẽ có một biên nhận. Ví dụ sau 100 khung gồm toàn byte 0x01, gateway gửi đúng định dạng sau.

```json
{"type":"pcm_ack","turn_id":"1","seq":100,"crc32":317463044}
```

CRC32 tính từ đầu lượt. Firmware chỉ nhận mốc mới khớp lượt và dữ liệu đã gửi trong phiên đã xác thực. TLS xác thực kết nối. Sau stop, chỉ phản hồi đúng giai đoạn và khung âm thanh phát trọn vẹn mới gia hạn. Gateway cũ không xác nhận khả năng này thì thiết bị bắt đầu tính hạn 14 giây từ stop. Vì hạn tiến triển ngắn hơn hạn xử lý 25 giây, tác vụ cloud chậm có thể bị thiết bị hủy trước khi server hết hạn.

## Kết nối lại và chống trùng

- Mỗi lượt có một bản PCM giới hạn theo số khung, tối đa 60 giây. Khi Deepgram đứt, socket mới gửi từ đầu, theo thứ tự, tối đa 64 khung mỗi đợt. Stop trong khi chờ kết nối vẫn được giữ. Mỗi socket chỉ nhận một CloseStream khi gửi xong. Bỏ sự kiện trễ của socket cũ. `DEEPGRAM_BATCH_ON_GAP=1` cho phép chuyển luôn sang WAV khi có Groq và khung mới hoặc stop đến trong lúc chờ.
- So sánh khoảng thời gian của final theo mẫu PCM. Đoạn dài hơn thay tất cả đoạn nằm trọn bên trong. Bỏ bản trùng hoặc đoạn con đến muộn, giữ từ lặp ở hai khoảng liền nhau. Nếu hai khoảng chỉ giao một phần hoặc cùng khoảng nhưng khác chữ, trả `ambiguous_final` và chuyển sang WAV khi có Groq. Thiếu Groq thì báo lỗi ASR.
- `Metadata.duration` phải khớp số byte PCM đã gửi với sai số 5 ms, kể cả khi có final không ghi thời gian. Nếu mọi đoạn có chữ đều có thời gian, kiểm tra riêng mốc final cuối, kể cả đoạn im lặng có mốc. Cho phép lệch 5 ms cộng tối đa một khung 20 ms (phần cộng không quá 10% độ dài PCM). Vượt mức này có thể gây `incomplete_final` khi im lặng dài. Khi thiếu mốc, giữ thứ tự nhận và bỏ kiểm tra đuôi. Không thể xác nhận ASR đã nhận đủ từng từ chỉ từ các mốc này.
- Gateway nhận tối đa 60 giây (3.000 khung, mỗi khung 20 ms). Firmware chấp nhận giới hạn này độc lập với hạn xử lý sau stop, vẫn thu tối đa 30 giây hoặc theo giới hạn thấp hơn của gateway.
- Với v6, gateway đổi `session_id` khi bắt đầu lượt mới sau `WS_MAX_TURNS_PER_SESSION` lượt (mặc định 100) hoặc khi đầy bộ nhớ ID. Giữ nguyên socket, xác thực, hạn mức và bảng chống trùng. ID số của firmware phải tăng qua các phiên trên cùng socket. Khi đổi phiên, gateway chặn mọi ID số đến mốc cao nhất đã dùng. ID dạng chuỗi không có thứ tự vẫn chiếm chỗ, tối đa hai lần giới hạn lượt. Khi đầy toàn ID loại này hoặc khi client trước v6 hết lượt, phải kết nối lại.
- Trên một socket, ID đã dùng vẫn bị chặn sau lượt rỗng, hủy hoặc bỏ qua TTS. Start và stop trùng khớp trong lúc xử lý không tạo công việc thứ hai. Không bỏ khung chỉ vì hai khung có cùng nội dung.
- Giữa các socket, chỉ thiết bị có `boot_id` hợp lệ mới dùng khóa (thiết bị đã xác thực, boot, lượt). Đặt chỗ trước khi gửi ASR. Một lần thử lại phải gửi cùng hướng dịch và toàn bộ PCM để đối chiếu SHA-256. Chỉ trả lại kết quả gần nhất tối đa một lần, khi socket cũ đã đóng và chưa nhận pong đúng sau phản hồi. Không chạy lại ASR, TTS, tính phí hay ghi nhật ký cho lần trả lại. Pong chỉ xác nhận tầng truyền. Nếu mất pong sau khi đã phát, loa có thể đọc hai lần. Firmware không tự lưu và gửi lại cả câu khi mất WSS.
- Mỗi tiến trình giữ tối đa 2.048 khóa, 5 phút sau khi kết thúc. Gói trả lời tối đa 1 MiB mỗi lượt và 8 MiB tổng. Khi hết chỗ cho khóa, gateway từ chối lượt mới có boot ID. Khi quá giới hạn byte hoặc mở lượt mới, bỏ phản hồi cũ và giữ khóa. Không bảo đảm chống trùng sau restart, qua replica hoặc sau TTL. Client cũ thiếu boot ID chỉ chống trùng trong từng phiên.

## PWA

Lịch sử chỉ hiển thị. Bắt đầu lượt kế tiếp, chuyển chế độ, xóa, đổi token hoặc ẩn trang làm mất quyền phát dữ liệu cũ. Callback HTTP, nhận giọng, xác nhận chiều dịch và TTS phải thuộc đúng lượt. PTT chỉ gửi phần final. Xóa ở PWA không tác động tới dữ liệu kế toán của gateway.

## Tự kiểm cục bộ

Dùng Node 22 và 24, Python 3.12, PlatformIO Core 6.2.0 trên Linux. Chạy phần Node với từng phiên bản. Các ca ASR, TTS và DOM dùng mô phỏng. Có WebSocket thật trên loopback và test C++ host. Các ca này chưa kiểm chứng bo, trình duyệt điện thoại hay nhà cung cấp thật.

```bash
set -eu
npm ci
node --test --test-concurrency=2
bash firmware/test/run_host_tests.sh
make -C firmware/host-protocol/host_test test
pio test -d firmware -e native
out=$(mktemp -d)
for pass in a b; do
  bash tools/build-es3c28p-release.sh "$out/$pass"
  diff -qr web/firmware/es3c28p "$out/$pass"
done
diff -qr "$out/a" "$out/b"
```

Bản thử dùng OTA 60005. Thời điểm manifest lấy từ `firmware/release-epoch.txt`, không phải giờ chạy lệnh. Script tạo thư mục build riêng, dùng boot_app0 của framework đang build và kiểm tra số OTA trong ảnh trước khi thay file. Việc so khớp cả thư mục sau build mới kiểm tra được ảnh và mã nguồn có cùng đầu ra. Hai lần build cùng toolchain không chứng minh mọi máy đều tái lập được. Các lệnh trên không ký, nạp hoặc xuất bản firmware.
