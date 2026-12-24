# MRBIT IoT Gateway v2.2.0 (Đa ngôn ngữ Việt / Hàn / Anh / Trung / Nga + WSS + Trade/MT5 Shadow Journal)

Gateway âm thanh & dịch thuật đa ngôn ngữ **5 thứ tiếng (20 cặp có hướng + identity): Việt (`vi`) ⇄ Hàn (`ko`) ⇄ Anh (`en`) ⇄ Trung (`zh`) ⇄ Nga (`ru`)** dành cho thiết bị **ESP32 (WSS PCM16)** và **Web PTT**, tích hợp **Nhật ký giao dịch Trade/MT5 chế độ Shadow (`executed: false`)**, viết hoàn toàn bằng **Node.js `>=18` built-in modules** (zero-dependency).

> **Nguyên tắc an toàn cốt lõi:**
> 1. **Không chứa khóa Cloud trên thiết bị:** Mọi API key (`OPENAI_API_KEY`, `GOOGLE_*`, `TRANSLATE_API_KEY`, `NN_SHADOW_API_KEY`) chỉ tồn tại trong biến môi trường của Gateway. ESP32 chỉ lưu token thiết bị riêng trong phân vùng `NVS`.
> 2. **Chỉ Journal & Shadow (`mode: "shadow"`, `executed: false`):** Hệ thống **KHÔNG** kết nối trực tiếp MT5, **KHÔNG** gọi `OrderSend`, **KHÔNG** đặt lệnh thật.
> 3. **Fail-Closed Auth & Bảo vệ P0 (giữ nguyên trên v2.2.0):**
>    - `NODE_ENV=production` chưa cấu hình `DEVICE_TOKENS`/`DEVICE_TOKEN` -> từ chối `/ws/audio` với `503 auth_not_configured`.
>    - So sánh `Bearer` token thiết bị và `X-API-Key` bằng thuật toán thời gian hằng (`crypto.timingSafeEqual` trên SHA-256).
>    - Token-bucket rate-limit theo IP cho HTTP (`60/phút`, `/journal` `30/phút` -> `429 Retry-After`) và WebSocket (`30/phút` -> `error: rate_limited`).
>    - Kiểm tra nghiêm ngặt `Content-Type: application/json` trên `POST` (`415 unsupported_media_type`).
>    - Khi dịch không khớp (`matched: false` hoặc `provider: 'none'`) -> **không gọi TTS**, gửi `{ type: "tts", state: "skipped", reason: "unmatched" }`.

---

## Bảng 5 Ngôn ngữ hỗ trợ (`server/languages.js`)

| Mã (`code`) | Tên tiếng Việt | Bản ngữ (`nativeName`) | Locale BCP-47 (Web / Google ASR-TTS) | LibreTranslate (`libreCode`) | Google Translate (`googleTranslateCode`) | OpenAI Whisper (`whisperCode`) | Alias tiêu biểu |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `vi` | Tiếng Việt | Tiếng Việt | `vi-VN` | `vi` | `vi` | `vi` | `vi-VN`, `vietnamese`, `việt` |
| `ko` | Tiếng Hàn | 한국어 | `ko-KR` | `ko` | `ko` | `ko` | `ko-KR`, `korean`, `hàn` |
| `en` | Tiếng Anh | English | `en-US` | `en` | `en` | `en` | `en-US`, `en-GB`, `english`, `anh` |
| `zh` | Tiếng Trung | 中文 | `zh-CN` | `zh` | `zh-CN` | `zh` | `zh-CN`, `zh-TW`, `cn`, `chinese`, `mandarin`, `trung`, `中文` |
| `ru` | Tiếng Nga | Русский | `ru-RU` | `ru` | `ru` | `ru` | `ru-RU`, `russian`, `nga`, `русский` |

---

## Cấu trúc thư mục

```text
mrbit-iot/
├── server/
│   ├── languages.js            # Registry ngôn ngữ tập trung (LANGUAGES, normalizeLanguage, languageInfo)
│   ├── gateway.js              # HTTP Server + RFC 6455 WebSocket (/ws/audio) + PHRASEBOOK 5 ngôn ngữ + ASR/TTS/Translate
│   └── trade.js                # Parser nhật ký Trade Việt/Anh/Trung/Nga + NN Shadow + LLM Summary + Ring buffer/JSONL
├── web/
│   └── index.html              # Giao diện PTT đa ngôn ngữ (2 dropdown + nút ⇄) + X-API-Key (sessionStorage) + Shadow Journal
├── docs/
│   ├── ARCHITECTURE.md         # Kiến trúc v2.2.0, bảng mã ngôn ngữ, attribution Xiaozhi (MIT), ghi chú về "UAL"
│   ├── ESP32_WSS.md            # Giao thức WSS /ws/audio đa ngôn ngữ (ví dụ en->ru, zh->vi), NVS, snippet C++ ESP32 I2S
│   └── TRADE_MT5_MAPPING.md    # Bảng ánh xạ Gateway -> MT5 (tham chiếu), từ khoá đa ngữ & cảnh báo rủi ro
├── test/
│   ├── gateway.test.js         # Kiểm thử HTTP, PHRASEBOOK, cloud translate, WAV builder
│   ├── ws.test.js              # Kiểm thử RFC 6455 WebSocket handshake, audio pipeline, chunk <=16KB, ping-pong
│   ├── trade.test.js           # Kiểm thử parser, SYMBOL_MAP_JSON, /journal, NN Shadow, LLM, WSS journal
│   ├── p0-security.test.js     # Kiểm thử riêng các chốt chặn P0 (auth fail-closed, rate-limit, 415, unmatched no-TTS)
│   └── multilingual.test.js    # Kiểm thử mở rộng 5 ngôn ngữ (registry, 20 cặp phrasebook, cloud code, WSS en->ru, trade zh/ru)
├── .env.example                # Mẫu cấu hình biến môi trường server
├── package.json                # Zero-dependency, Node >= 18.0.0, version 2.2.0
└── render.yaml                 # Cấu hình triển khai Render (startCommand: node server/gateway.js)
```

---

## Khởi chạy nhanh & Ví dụ `curl`

```bash
# Chạy toàn bộ bộ kiểm thử (offline 100%, không cần mạng)
npm test

# Chạy server phát triển (mặc định PORT=8080)
npm start
```

```bash
# 1. Lấy danh sách 5 ngôn ngữ từ registry (không cần X-API-Key)
curl -s http://localhost:8080/languages

# 2. Dịch Việt -> Trung (chấp nhận alias như vi-VN -> zh-CN)
curl -s -X POST http://localhost:8080/translate \
  -H "Content-Type: application/json" \
  -d '{"text":"cảm ơn rất nhiều","source":"vi","target":"zh"}'
# -> {"translatedText":"非常感谢","source":"vi","target":"zh","provider":"dictionary","fallback":false,"matched":true}

# 3. Ghi nhật ký Shadow tiếng Trung hoặc tiếng Nga (executed: false)
curl -s -X POST http://localhost:8080/journal \
  -H "Content-Type: application/json" \
  -d '{"text":"买黄金 2650 sl 2640 tp 2670"}'
```

---

## Các Endpoint HTTP & WebSocket

| Giao thức | Đường dẫn | Mô tả |
| --- | --- | --- |
| `GET` | `/healthz` | Trạng thái hệ thống (`version: "2.2.0"`, `languages: ["vi","ko","en","zh","ru"]`, `wsPath: "/ws/audio"`, các cờ `*Configured`) |
| `GET` | `/languages` | Danh sách registry 5 ngôn ngữ kèm `locale`, `libreCode`, `googleTranslateCode`, `whisperCode` (không yêu cầu auth) |
| `GET` | `/` | Giao diện Web PTT giữ-để-nói 5 ngôn ngữ (`text/html; charset=utf-8`) |
| `POST` | `/translate` | Dịch `{ text, source, target }` mọi cặp trong 5 ngôn ngữ (`source == target` trả `provider: "identity"`, `matched: true`) |
| `POST` | `/journal` | Phân tích & lưu nhật ký giao dịch Việt/Anh/Trung/Nga `{ text, deviceId? }` + NN Shadow + LLM tóm tắt |
| `GET` | `/journal?limit=50` | Truy vấn danh sách nhật ký Shadow mới nhất trong bộ nhớ vòng |
| `WSS` | `/ws/audio` | Kênh WebSocket song công đa ngôn ngữ cho ESP32: `hello`, `listen`, PCM16 binary, `stt`, `translation`, `tts`, `journal`, `shadow` |

Chi tiết kiến trúc và tích hợp phần cứng xem thêm tại:
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- [docs/ESP32_WSS.md](docs/ESP32_WSS.md)
- [docs/TRADE_MT5_MAPPING.md](docs/TRADE_MT5_MAPPING.md)