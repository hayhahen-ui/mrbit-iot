# Audit độc lập mrbit-iot

Phạm vi đối chiếu gồm repo `hayhahen-ui/mrbit-iot`, `main` tại `34c5db6e4244c79b658fb98ce323a0cb6aba282a`, worktree patch chưa commit, và endpoint công khai `https://mrbit-iot.onrender.com`.

## Xác nhận trạng thái

- Mục tiêu là thiết bị ESP32-S3 ES3C28P dịch Việt, Anh, Hàn, Trung, Nga hai chiều. Gateway Node.js xử lý WSS, ASR Deepgram Nova-3, TTS Edge, dịch River/FreeModel. Sản phẩm có Dịch và Học tập.
- Live tự kiểm ngày 30/12/2026. `/healthz` sau cold-start trả `200` với `version=6.0.0`, `asrConfigured=true`, `ttsConfigured=true`, `deviceAuthConfigured=true`, `journalStorage=jsonl`, `llmConfigured=false`, `nnShadowConfigured=false`. Lần gọi đầu trả `502`, các lần sau hồi phục `200`.
- `/hoc-tap` trả `200`. `learning-data-math3.js` live tự kiểm `81` bài, `16` chủ đề, `validateCatalog=[]`, isolation `{rights_status:"unverified",publishable:false,pilot:false}`.

## Mâu thuẫn đã đối chiếu

- Gói ngữ cảnh gọi service live là `mrbit-iot`. `render.yaml:5`, `README.md:91` và JSON `/healthz` live đều ghi `service="mrbit-iot-gateway"`. Không có suy luận đổi service từ tên context.
- Gói ngữ cảnh ghi health đã ổn. Probe live lần đầu trả `502` khi cold-start, sau retry trả `200`. Đây là quan sát vận hành mới, không được hạ thành claim SLA.
- Gói ngữ cảnh mô tả River Qwen và FreeModel cho luồng dịch. Live `llmConfigured=false`, `nnShadowConfigured=false` chỉ là trạng thái LLM trade-shadow tại `server/trade.js:701-704`, không đủ kết luận provider dịch tắt. Không tuyên bố translation provider từ hai trường này.
- README tại reference `34c5db6` mô tả `asrMinutes` theo `JOURNAL_MAX`, còn code `server/trade.js:842-847` cộng toàn bộ usage store. README đã sửa tại worktree `README.md:59`.
- Chưa có bằng chứng bo thật, E2E loa thật, OTA rollback trên chip, journal persistent disk Render, SIM 4G, WSS public với token thật, hoặc pilot trẻ có đồng ý và quy trình xóa dữ liệu.

## Entry chain

1. Browser gọi `server/gateway.js:3533-3597` cho `/translate` và `/api/learning/voice`.
2. Firmware gọi `firmware/src/ws_client.cpp:183-224` qua WSS tới `/ws/audio`.
3. `server/audio.js:983-1008` kiểm tra TLS proxy, Origin, rate limit, token và tạo session.
4. `server/audio.js:620-898` xử lý hello, `listen.start`, PCM 640 byte, `listen.stop`, `turn_id`, replay và state machine.
5. `server/audio.js:363-535` chạy ASR, dịch, TTS theo deadline một lượt.
6. `server/deepgram.js:41-477` giữ PCM replay có giới hạn, reconnect một lần, KeepAlive, kiểm duration Metadata và backpressure.
7. `firmware/src/protocol.cpp:377-489` giải mã phản hồi và `firmware/src/main.cpp:498-645` chuyển state sang loa.

## P0 và P1

| Mức | Trạng thái | Phát hiện | Bằng chứng |
|---|---|---|---|
| P0 | Không thấy trong scope hiện hành | Không có P0 code còn mở sau hai vòng review. Pilot vẫn bị khóa `pilot:false`. | Live `learning-data-math3.js`, `test/voice-resilience.test.js`, `test/auth-session.test.js`, `test/build-guard.test.js` |
| P1 | Mở | Journal JSONL chưa được chứng minh bền vững trên Render. Blueprint đang `plan: free`, không khai báo persistent disk. Restart instance có thể mất active và archive. | `render.yaml:3-10`, `README.md:57`, live `/healthz` chỉ chứng minh `journalStorage=jsonl` |
| P1 | Mở | OTA có chữ ký, hash và floor NVS. Chưa có boot-time rollback confirmation, secure boot, flash encryption, hoặc policy anti-rollback của bootloader. | `firmware/src/ota.cpp:35-117`, `firmware/src/ota.cpp:53`, `firmware/src/main.cpp:726-770`, `firmware/platformio.ini:30-56`, `firmware/ES3C28P.md:142-159` |
| P1 | Mở | Bo thật, mic ES8311, loa, pin, Wi-Fi recovery, WSS public, E2E firmware → gateway → ASR → dịch → TTS → loa chưa chạy trên chip. Host E2E chỉ chạy C/C++ simulator với Node local và ASR/TTS giả lập. | `test/voice-resilience.test.js:889-1149`, `firmware/platformio.ini:30-56` |
| P1 | Mở | SIM 4G chưa có firmware path. Build guard cố ý loại `MRBIT_ENABLE_LTE` và `MRBIT_ENABLE_5G`. Code runtime chỉ gọi Wi-Fi. | `firmware/include/config.h:5-10`, `firmware/src/main.cpp:706-722` |
| P1 | Mở | Render cold-start 502 quan sát được một lần khi gọi `/healthz`, sau đó tự hồi phục. Chưa có bằng chứng boot SLA hoặc retry ở edge ngoài firmware backoff. | curl live ngày 30/12/2026, `firmware/include/config.h:89-102` |
| P1 | Mở | Pilot trẻ vẫn cách ly. Route learning voice có `no-store`, xóa PCM sau xử lý và không ghi audio. Chưa có consent ledger, retention policy, operator workflow xóa theo cá nhân, hoặc bằng chứng phụ huynh. | `server/gateway.js:2397-2458`, live isolation flags |
| P1 | Đã đóng trong patch | Replay cũ giữ entry đã bị supersede trong capacity. Reproducer trên source `34c5db6` dừng tại `fail=2048`. Patch dùng tombstone dedup rẻ, bounded `capacity*4`, fail-closed khi bound đầy. | `server/turn-replay.js:8-91`, `test/turn-replay-capacity.test.js` |
| P1 | Đã đóng trong patch | Firmware nhận JSON prefix hợp lệ kèm trailing bytes, duplicate key hoặc trailing comma. Probe trên source `34c5db6` chấp nhận cả ba. Patch strict recursive parser, depth 16, duplicate-key rejection, complete-envelope check. | `firmware/src/protocol.cpp:140-255`, `firmware/src/protocol.cpp:377-385`, `firmware/test/test_protocol.cpp:155-161` |
| P1 | Đã đóng trong patch | Serial log firmware in transcript ASR. Patch chuyển sang turn metadata và không in translated text. | source `34c5db6` `firmware/src/main.cpp:505-506`, worktree `firmware/src/main.cpp:505-519`, `test/firmware-privacy.test.js` |
| P1 | Đã đóng trong patch | `DELETE /journal` chưa tồn tại, và temp JSONL crash-left có thể giữ dữ liệu sau thao tác xóa. Patch admin-only DELETE, xóa trade + ASR store, archive và `*.tmp`. | `server/audio.js:185-220`, `server/journal-store.js:187-208`, `server/trade.js:861-866`, `test/journal-delete.test.js`, `test/journal-duration-window.test.js` |
| P1 | Đã đóng trong patch | `durationLog` cắt còn 40.000 dòng sau khi vượt 50.000, làm quota window thiếu dữ liệu. Reproducer 50.001 dòng trả 40.000. Patch scan JSONL exact khi index bị truncate. | `server/journal-store.js:40-52`, `server/journal-store.js:143-185`, `test/journal-duration-window.test.js` |
| P1 | Đã đóng trong patch | README cũ mô tả `GET /journal` chỉ cộng `JOURNAL_MAX` ASR rows, trong khi `server/trade.js:842` cộng toàn bộ usage store. README đã sửa. | `README.md:59`, `server/trade.js:839-855` |

## Invariant và phản ví dụ

| Invariant | Phản ví dụ đã chạy | Kết quả hiện tại |
|---|---|---|
| Envelope server → firmware phải là JSON object hoàn chỉnh | `{"type":"error"}garbage`, duplicate `type`, trailing comma | Bị từ chối `invalid_json` |
| `turn_id` là request identity của v6 | Gửi `requestId` nhưng không gửi `turn_id` | Local gateway trả `invalid_turn_id`. `server/audio.js:691-727` và `firmware/src/protocol.cpp:393-396` chỉ nhận `turn_id`/`turnId` |
| Một socket chỉ có một recording/job | start lặp, stop stale, abort stale trong `server/audio.js:690-737` | Host E2E và voice-resilience pass |
| PCM frame là 640 byte, PCM binary không đốt control rate-limit | frame sai độ dài, PCM sau abort, binary trong idle | Host E2E, `test/voice-resilience.test.js:549-585` pass |
| Deadline tổng nhỏ hơn 30 giây | ASR, dịch, TTS resolver treo và kết quả cũ trả muộn | `turn_timeout`, stale result không chạm lượt mới |
| Reconnect không nhân đôi PCM | cắt socket tại 100 vị trí, cắt trong deferred flush | `test/voice-p0.test.js:125-137`, `test/voice-p0-stream.test.js:66-92`, `test/voice-p0-stream.test.js:186-206` pass |
| Backpressure phải dừng fail-closed | `bufferedAmount` cao, send callback lỗi, upstream hang | `deepgram` fallback hoặc `backpressure`, targeted tests pass |
| Auth thiếu hoặc xung đột phải fail-closed | token CR/LF, token trùng API key, cookie sai CSRF | 401/403/503, không lộ key |
| Mic và amp fail-safe | boot, fault, timeout, abort | source `firmware/src/main.cpp:258-259`, `firmware/src/main.cpp:363-397`, host tests pass. Board thật chưa chạy |
| Journal xóa phải bao phủ active, archive, ASR, temp | active + archive + crash-left temp | test hiện tại pass. Backup ngoài volume vẫn tồn tại |
| OTA chỉ nhận descriptor đúng version, size, digest, signature | signature sai, size sai, digest sai, downgrade, power-loss reservation | `firmware/test/test_ota.cpp` và `test/ota-signature.test.js` pass host. Chip rollback chưa chứng minh |

## Patch đã áp dụng

- `server/turn-replay.js` giữ dedup key dưới dạng tombstone không chứa audio. Capacity audio không còn bị ăn bởi turn đã supersede. Tombstone table bounded `capacity*4` và từ chối turn mới khi cần giữ invariant dedup.
- `firmware/src/protocol.cpp` thêm strict JSON parser bounded depth 16, reject duplicate keys, trailing bytes, invalid number/literal, trailing comma.
- `firmware/src/main.cpp` loại transcript và translated text khỏi serial diagnostics. Display vẫn hiển thị bản dịch cuối trong RAM, đây là hành vi UI và chưa có physical privacy test.
- `server/journal-store.js` thêm exact disk scan cho quota window sau khi duration index bị bounded, và dọn crash-left temp files trong `clear()`.
- `server/trade.js` thêm `clearJournal()` cho trade store và ASR usage store.
- `server/audio.js` thêm `DELETE /journal`, chỉ `JOURNAL_ACCESS_TOKEN`, chặn trong drain.
- `firmware/src/ota.cpp` đóng các nhánh thiếu `HTTPClient::end()` và đóng reader Preferences. Đây là resource cleanup, không phải rollback proof.
- `README.md` sửa contract `asrMinutes` theo implementation thật và ghi endpoint delete.

## Test thật đã chạy

```text
HEAD 34c5db6e4244c79b658fb98ce323a0cb6aba282a
npm test
348 pass, 0 fail

bash firmware/test/run_host_tests.sh
HOST TESTS OK
- test_board_es3c28p OK
- PCM over TLS: 643/643 cuts OK
- test_fsm, heartbeat, link policy, OTA policy, test_pcm_proc,
  test_protocol, test_ptt, test_resilience, stream guard, test_ws_frame OK

node --test test/journal-duration-window.test.js test/journal-delete.test.js \
  test/turn-replay-capacity.test.js test/firmware-privacy.test.js
6 pass, 0 fail

node --test --test-name-pattern='Deepgram handles hang|Total turn deadline|Compiled C++ firmware|Graceful server.drain|ASR minute counter' \
  test/voice-resilience.test.js
5 pass, 0 fail

node --test test/build-guard.test.js test/ota-signature.test.js test/journal-duration-window.test.js
4 pass, 0 fail

npm audit --omit=dev --audit-level=high
found 0 vulnerabilities

git diff --check
pass
```

Failure injection và fuzz đã chạy

- Source baseline replay probe trả `{"baseline_fail_at":2048}`.
- Source baseline firmware probe chấp nhận `trailing`, `duplicate key`, `trailing comma`.
- Current firmware parser nhận 2 dòng hợp lệ trong corpus gồm 5.009 dòng, không crash và không chấp nhận các dòng malformed cố định.
- Live request với `requestId` không có `turn_id` trả `invalid_turn_id`.
- Live `/healthz` lần đầu trả `502` trong cold-start probe. Retry sau đó trả `200`.
- `python3 -m platformio run -d firmware -e es3c28p` chưa chạy được vì runtime không có module `platformio`. Không có claim firmware ESP32 build pass.

## Hai vòng tự review

### Vòng 1

- Soi entry chain, schema, auth, state, replay, reconnect, backpressure, journal, firmware privacy và OTA.
- Chạy baseline counterexamples cho replay, JSON prefix và serial transcript.
- Patch tối thiểu các lỗi có test host ngay.

### Vòng 2

- Fuzz 5.002 input JSON, inject ASR hang, HTTP 401/429, reconnect giữa PCM, send backpressure, stale result, journal archive rotation, restart và drain.
- Phát hiện thêm quota window bị cắt 40.000 dòng và temp file không bị xóa. Patch exact disk scan, cleanup temp và sửa README theo code.
- Rerun full Node suite, host C/C++ suite, OTA signature, auth, journal, replay. Không còn test failure trong scope.

## Thiết kế OTA cần Anti và Devin triển khai

1. Giữ descriptor hiện tại. Chuỗi ký phải là `MRBIT ES3C28P <version> <size> <sha256>`, ECDSA P-256 SHA-256, chữ ký P1363 64 byte.
2. Bổ sung `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y`, hai OTA app partitions, secure boot v2 và flash encryption trong profile thật. Ghi lại config thực tế trong artifact build.
3. Boot mới ở `ESP_OTA_IMG_PENDING_VERIFY` chỉ được gọi `esp_ota_mark_app_valid_cancel_rollback()` sau self-test audio init, CA parse, Wi-Fi, WSS 101, hello v6 và một turn synthetic thành công. Không mark valid ngay tại đầu `setup()`.
4. Self-test thất bại hoặc watchdog reset trước mark valid phải để bootloader rollback. Floor NVS chỉ tăng sau digest, version marker, signature và activation đều hợp lệ.
5. Test host cần thêm state machine `pending → valid` và `pending → rollback`, mất điện trước và sau floor reservation, image cũ có signature đúng nhưng version thấp, image đúng descriptor nhưng marker sai.
6. Test trên bo phải đọc boot partition, `esp_ota_get_state_partition`, running version, floor, rollback count và readback SHA-256 sau mỗi lần cắt nguồn.

## Checklist nạp bo và E2E thật

1. Chụp schematic và pin map đúng lô ES3C28P. Xác nhận GPIO 35, 36, 37 không được dùng. Đo chập nguồn trước cấp điện.
2. Cài PlatformIO với đúng `firmware/platformio.ini`, chạy `pio run -d firmware -e es3c28p`. Lưu toolchain version, binary SHA-256, partition table và size.
3. Nạp bootloader, partitions, firmware và LittleFS. Không nạp secret vào source. Provision NVS qua USB, đặt Wi-Fi, device ID, device token riêng, CA PEM.
4. Kiểm boot serial. `audio init`, ES8311 I2C `0x18`, amp GPIO1 HIGH ở idle, mic off, màn hình, touch, ADC pin.
5. Kiểm WSS. TLS CA verify, hostname, HTTP 101, hello v6, `audio_params`, `max_frames`, `turn_timeout_ms`, heartbeat.
6. Chiều Việt → đối tác. Ghi 20 câu yên tĩnh và 20 câu có ồn, lưu timestamp, frame count, ASR text, translation, TTS start/stop, audio bytes, latency p50/p95, không lưu raw child audio.
7. Chiều đối tác → Việt. Lặp đủ Anh, Hàn, Trung, Nga. Kiểm số, phủ định, câu lặp, câu dài, `matched:false` không phát TTS.
8. Failure injection. Rút Wi-Fi khi recording, khi chờ ASR, khi TTS. Ép timeout từng chặng. Gửi stop lặp, stale abort, duplicate turn, frame_count sai, reconnect giữa frame.
9. Backpressure. Giảm tốc loa và kiểm PCM queue không tăng vô hạn. Xác nhận amp tắt khi timeout, abort, WSS close, fault.
10. Journal. Gắn persistent disk Render trước pilot. Ghi một lượt, restart service, đọc lại, rotate archive, gọi DELETE admin, xác nhận active, archive, ASR và temp đều biến mất.
11. OTA. Cài version N, cài N+1, cắt nguồn trước digest, sau digest trước floor, sau floor trước activate, boot lỗi trước mark valid, kiểm rollback về N. Thử signature sai, size sai, hash sai, version thấp, redirect, gzip/chunked.
12. Chỉ mở pilot sau rights ledger, người duyệt, ngày duyệt, căn cứ quyền, đồng ý phụ huynh, retention/xóa dữ liệu và mic PTT có log kiểm chứng. Giữ `rights_status=unverified`, `publishable=false`, `pilot=false` cho tới khi đủ.

## Đối ứng

Anti nên tích hợp patch replay, strict schema, journal exact scan/delete, privacy serial và test outputs. Anti cần giữ nguyên isolation flags và không đưa OTA rollback thành claim đã xong.

Devin nên soi state machine `turn_id`, replay tombstone bound, stale result, `ws.binary` drain, Deepgram reconnect budget, journal scan sau rotation, DELETE race với append, và OTA pending-verify state machine.

Rủi ro còn lại là Render ephemeral storage, cold-start 502, OTA bootloader policy, secure boot, bo thật, WSS public, SIM 4G, chi phí/độ trễ provider, privacy phụ huynh và pilot. Chưa merge và chưa deploy.
