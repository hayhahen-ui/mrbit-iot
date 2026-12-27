# Đối ứng v6 — ghép từ 5 bản (25/12/2026)

Base: `hayhahen-ui/mrbit-iot` main `6d33d2b` (v5.0.0, 120 test). Chưa push/merge/deploy.

## Bảng so sánh thật

| Tiêu chí | GPT 138 | Grok 130 | Notion 129 | Nội bộ 131 | ML dở |
|---|---|---|---|---|---|
| WSS auth | Device-Id+Bearer từng thiết bị, fail-closed 503 khi chưa token, origin, max conn 16 | token fail-closed | token chung | token fail-closed | auth, QA cảnh báo special-case 400 |
| Rate-limit | upgrade+control+journal riêng, 429+Retry-After | global+per-IP, max turns/session 100 | cơ bản | control 30/phút | có |
| Heartbeat | ping/pong ứng dụng, chưa ping khung định kỳ | — | — | ping khung 30s | — |
| Audio cap | 55s/lượt, frame 16KB, fragment trần | 30s, chunk TTS | 10s cố định | 30s, frame 256KB | PCM16 20ms |
| ASR/TTS | adapter openai/google/none, key header server, matched:false không TTS | tương tự | tương tự, vi→ko cố định phía firmware | tương tự, TTS PCM 24kHz báo đúng | speech.js, QA cảnh báo special-case 429 |
| Journal | JSONL bền: fsync, rename nguyên tử, archive segment không xóa, khôi phục sau restart, corrupt fail-closed | archive dir + đếm archived | rotate theo byte nhưng **xóa archive cũ nhất** | RAM+archive, đầy 507 giữ dữ liệu | ring-to-archive |
| Firmware | board/main gọn, provision.py serial, build báo RAM 15,4% | module es8311/nvs/ui/ws, partitions 16MB, checklist flash | lib es8311 thanh ghi, CA, UI tối giản | driver ES8311/TFT ILI9341V/touch FT6336G/PTT GPIO14-21/watchdog/NVS/TLS CA, build thật RAM 22,6% Flash 17,8% | pure-C protocol + host-test, chưa app ESP32 |

## Lấy ý nào của ai

- **Nền gateway: GPT** — test nhiều nhất (138), journal JSONL bền không xóa dữ liệu (đúng luật kho đầy dừng ghi), auth từng thiết bị, rate-limit 3 lớp, `provision.py`.
- **Nội bộ v6:** heartbeat ping khung RFC6455 `WS_HEARTBEAT_MS=30000`, mất pong 1 nhịp đóng 1001 (ghép vào `server/websocket.js`); firmware ES3C28P đầy đủ làm nền `firmware/` (ES8311/TFT/touch/PTT/NVS/TLS, cấm GPIO35/36/37, không setInsecure).
- **Grok:** `WS_MAX_TURNS_PER_SESSION=100` (ban đầu là trần cứng; hiện làm mới cửa sổ lượt mà không ngắt WSS); checklist flash `docs/ES3C28P_FLASH_CHECKLIST.md`.
- **ML AI dở:** pure-C protocol layer + host-test vào `firmware/host-protocol/` — chạy thật 248 checks (ws_proto 85, json_lite 27, app_protocol 68, ui_model 22, board_pins 46), 0 fail.
- **Notion:** ý rotate journal theo dung lượng được ghi nhận nhưng **không lấy** cơ chế xóa archive cũ nhất (trái luật không tự xóa dữ liệu); journal GPT đã archive segment không xóa. Firmware Notion cố định vi→ko nên không lấy làm nền.
- Thêm 1 test ghép heartbeat + turn-limit. Version 6.0.0.

## Kiểm chứng bản ghép

- `npm test`: **139/139 pass** (120 cũ + 18 GPT + 1 ghép).
- Host-test ML: **248/248 checks**.
- PlatformIO `pio run -e es3c28p`: **SUCCESS**, RAM 73.932/327.680 B (22,6%), Flash 1.167.280/6.553.600 B (17,8%).

## Điểm thiếu / chờ quyết

- Chưa nạp/chạy bo ES3C28P thật: chiều màn MADCTL, trục cảm ứng, chiều I2S DO/DI lô Diymore, mic gain/volume.
- Cần key ASR/TTS thật + `DEVICE_TOKENS` trên Render trước khi mở WSS production; journal JSONL trên Render ephemeral cần persistent disk/DB.
- WSS PTT mặc định 55s/lượt; giao thức hiện hỗ trợ tối đa 60s / 3.000 khung. Nghe liên tục bằng Web Speech không dùng giới hạn WSS.
- Chưa OTA; provisioning qua serial `firmware/provision.py` + NVS.
