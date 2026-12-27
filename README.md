# mrbit-iot-gateway (v6.0.0)

Gateway dịch văn bản và giọng nói 5 ngôn ngữ (Việt, Hàn, Anh, Trung, Nga), hỗ trợ hội thoại 2 chiều, chọn model River/FreeModel và cấp gói nạp WiFi/SIM/eSIM cho MRBIT IoT. Hỗ trợ Node.js 22.x và 24.x. Test host cần g++ C++17.

## Chạy và kiểm thử

```bash
npm ci
npm start                 # node server/gateway.js, mặc định cổng 8080
npm test                  # node --test, toàn bộ test trong test/
npm run detect -- --ua "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)"
npm run wifi-qr -- --json
npm run sim-profile -- --json
npm run claim -- --ua "MRBIT-IoT/1.0" --json
```

## ESP32, WSS và nhật ký shadow

Dùng `npm start` để chạy `server/gateway.js`. Xem [firmware/README.md](firmware/README.md) để build, nạp bo và thiết lập NVS. Đưa các giá trị trong `.env.example` vào môi trường tiến trình khi chạy.

### Kết nối thiết bị

- Bên ngoài dùng `wss://mrbit-iot.onrender.com/ws/audio`. Render hoặc reverse proxy kết thúc TLS, chuyển HTTP/1.1 Upgrade tới cổng Node nội bộ. Không công khai cổng WS thuần. Với proxy riêng, chuyển nguyên header Upgrade, Connection, Device-Id và Authorization. Đặt `TRUST_PROXY_HOPS` đúng số proxy tin cậy và chỉ bật `WS_TRUST_TLS_PROXY=1` khi đã cô lập cổng gốc. Để test WS thuần trên loopback, bật `WS_ALLOW_LOOPBACK=1` ngoài production với `TRUST_PROXY_HOPS=0`.
- Gateway giới hạn toàn bộ message nhận, kể cả khi chia frame, theo `WS_MAX_FRAME_BYTES` (mặc định 16 KiB, tối đa 64 KiB). Text nhận tối đa 16 KiB. Gateway gửi tới bo tối đa 32 KiB text hoặc 4 KiB binary mỗi frame. Control frame giới hạn 125 byte.
- Gán từng thiết bị một token ngẫu nhiên độc lập qua `DEVICE_TOKENS`, định dạng `id1:token1,id2:token2`. ID dài 1–96 ký tự ASCII gồm chữ, số, dấu chấm, gạch ngang hoặc gạch dưới. Không dùng dấu phẩy hoặc khoảng trắng trong token. Với một bo có thể đặt `DEVICE_ID` và `DEVICE_TOKEN`. Token dài 8–256 ký tự ASCII hiển thị. Gateway từ chối ID `*`, thiếu ID, token trùng giữa các bo hoặc dùng chung khóa API hay token quản trị, dịch, cấp cấu hình. Proxy phải ghi đè `X-Forwarded-Proto` thành `https` cho kết nối TLS.
- Handshake phải có `Device-Id` và `Authorization: Bearer <device-token>`. Không dùng query string. Thiếu cấu hình trả 503 ở mọi môi trường, sai thông tin trả 401. Client phần cứng không gửi Origin. Nếu có Origin, giá trị phải khớp chính xác `WS_ALLOWED_ORIGIN`.
- Trước Upgrade áp hạn mức theo IP, tối đa 16 kết nối đồng thời mặc định. Vượt mức trả HTTP 429 kèm Retry-After. Sau 101, hạn mức điều khiển theo ID trả JSON `error` với `status:429`. Khung PCM hợp lệ không tính như lệnh điều khiển. Mỗi lượt đã thu còn dùng hạn mức dịch v5 theo IP và toàn cục. Dùng ping/pong để duy trì phiên rỗi.
- `GET /languages` trả 5 mã cùng locale. `GET /healthz` giữ các trường v5 và bổ sung `wsPath`, `languages`, `deviceAuthConfigured`, `asrConfigured`, `ttsConfigured`, `journalAuthConfigured`, `journalStorage`, `journalStorageError`, `journalMax`, `nnShadowConfigured`, `llmConfigured`. Đây là trạng thái cấu hình và lỗi lưu trữ quan sát được. Không có lệnh gọi cloud nào trong health check.

### Giao thức một lượt

Gửi từng đối tượng dưới đây trong **một message text riêng**. Chờ phản hồi hello trước khi bắt đầu. Giữa start và stop, gửi từng message binary **640 byte** PCM16 signed little-endian mono, 16.000 Hz, 320 mẫu mỗi 20 ms, không có header WAV.

```json
{"type":"hello","version":6,"source":"vi","target":"ko","audio_params":{"format":"pcm16","sample_rate":16000,"channels":1,"frame_duration":20}}
{"type":"listen","state":"start","turn_id":"1","source":"vi","target":"ko"}
{"type":"listen","state":"stop","turn_id":"1","frame_count":50}
```

- Hello trả `session_id`, `audio_params`, `turn_timeout_ms` và `max_frames`. Giữ một lượt tại một thời điểm. Đảo `source` và `target` ở start kế tiếp. Gửi `{"type":"abort","turn_id":"1"}` để hủy. Mỗi lượt dùng một ID chuỗi mới trên kết nối. Gateway tự làm mới cửa sổ xử lý sau `WS_MAX_TURNS_PER_SESSION` lượt (mặc định 100), giữ nguyên WebSocket, `session_id` và cặp ngôn ngữ. Chống trùng ID giữ cửa sổ hiện tại và liền trước; rate limit/quota không được đặt lại. Ví dụ trên gửi 50 khung. Firmware dùng đúng số khung đã gửi.
- Thứ tự phản hồi là `stt`, `translation`, rồi `tts` state `start`, các khung binary, `tts` state `stop`. Khung cuối đệm 0. Nếu trượt từ điển, trả nguyên văn hoặc thiếu TTS, server gửi `tts` state `skipped` và không phát âm thanh. Khi lỗi đọc `error.code`. Khi thiếu ASR, mã là `asr_not_configured`.
- Gateway đặt `WS_MAX_AUDIO_SECONDS` từ 1 tới 60 giây, mặc định 55. Mỗi giây có 50 khung PCM (20 ms/khung); trần giao thức là **60 giây / 3.000 khung**. Firmware dùng `max_frames` trong hello và tự gửi stop khi chạm giới hạn thu. Gateway chấp nhận khung thứ 3.000 nếu cấu hình 60 giây, trả `audio_too_long` cho khung thừa và từ chối khung sai kích thước. Deadline xử lý sau `listen.stop` độc lập với giới hạn thu: 50–29.500 ms, mặc định 25.000 ms. Web Speech dùng API riêng, không dùng giới hạn WSS này. Giới hạn bản chép lời: 2.000 ký tự UTF-16.
- Hạn toàn lượt 29 giây tính từ start, gồm thu và phát. Deepgram chờ tối đa 2,5 giây sau stop, ASR dự phòng 5,5 giây, dịch 6,5 giây và tổng hợp 6,5 giây. Hạn toàn lượt luôn ưu tiên. Edge chạy trong worker, thử tối đa hai lần, mỗi lần 3 giây. Khi thất bại thiết bị giữ bản dịch và nhận tts.skipped.
- Deepgram tắt endpointing, KeepAlive mỗi 4 giây, thử nối lại sau 100/200 ms trong lúc thu nếu có thể phát lại toàn bộ trong 128 KiB. Khi hàng đợi vượt mức này, chuyển sang WAV đầy đủ. Ba lỗi liên tiếp ngắt thử kết nối 15 giây. Chỉ dùng final sau khi Metadata khớp lượng PCM đã gửi trong sai số một khung (20 ms, 320 mẫu). Final có timestamp phải đạt mốc 90% thời lượng, với dung sai thêm tối đa một khung và không quá 1/4 lượt thu ngắn. Chỉ ghép phần hậu tố/tiền tố trùng khi timestamp cho thấy hai đoạn chồng nhau; đoạn không có timestamp được giữ nguyên thứ tự. Lọc im lặng trước Groq theo biên độ, có thể nhầm tiếng ồn với lời nói.
- Journal tính thời lượng PCM hợp lệ nhận tại Gateway một lần mỗi lượt, gồm lượt hủy. Theo dõi `asrJournalFailures` và `journalStorageError` qua healthz. SIGTERM/SIGINT hủy lượt và đợi ghi đĩa.
- Đặt `TRANSLATE_PROVIDER=auto` cùng cấu hình River và FreeModel của v5 để dùng chung model registry, cooldown, timeout và quota. Khi không bật cloud, từ điển Việt–Hàn vẫn có hiệu lực. `matched:false` luôn bỏ qua tổng hợp tiếng, trường bản dịch để trống.
- Đặt `ASR_PROVIDER=deepgram` và `DEEPGRAM_API_KEY` để stream PCM lên Nova-3 từ khung đầu tiên của lượt. Mỗi lượt dùng đúng một mã nguồn `vi/ko/en/zh/ru` theo `listen.start`. Đặt thêm `GROQ_API_KEY` để gửi WAV của lượt sang Groq Whisper Large V3 Turbo khi Deepgram lỗi hoặc trả transcript rỗng. Có thể chạy Groq trực tiếp với `ASR_PROVIDER=groq`.
- Đặt `TTS_PROVIDER=edge` để dùng Edge TTS không cần khóa. Các giọng là HoaiMy (vi), SunHi (ko), Jenny (en), Xiaoxiao (zh) và Svetlana (ru). Gateway giải mã về PCM16 mono 16 kHz và lưu tối đa 128 cặp câu và giọng trong cache RAM 8 MiB.
- `none` vẫn là mặc định khi không có cấu hình speech. Có thể chọn `openai` hoặc `google` cho ASR/TTS với các khóa tương ứng trong `.env.example`. `SPEECH_TIMEOUT_MS` mặc định 20 giây cho mỗi yêu cầu hoặc bước hoàn tất stream. Chỉ bật khi được phép gửi giọng nói hoặc văn bản tới nhà cung cấp.
- Blueprint Render đặt sẵn hai provider. Với dịch vụ Render hiện có, kiểm tra build command `npm ci --omit=dev` và đặt các biến provider cùng khóa ASR trong Dashboard. `asrConfigured` và `ttsConfigured` báo trạng thái cấu hình.

### Nhật ký Trade/MT5

- POST `/journal` với `Content-Type: application/json` và body `{"text":"BUY XAUUSD M15 entry 2300 SL 2290 TP 2320 lot 0.1"}`. GET `/journal?limit=50` nhận bản ghi mới nhất trước, limit 1–500. Cả hai yêu cầu xác thực thiết bị như WSS. Khóa riêng `JOURNAL_ACCESS_TOKEN` trong Bearer dành cho quản trị có thể xem mọi ID hoặc ghi với trường `deviceId`. Token này không mở được WSS.
- Có thể gửi `{"type":"journal","text":"..."}` trong phiên đã hello. Kênh giọng nói tự ghi nếu lời gốc hoặc bản dịch có dấu hiệu giao dịch theo `server/trade.js`. Lượt khớp trả thêm `journal` và `shadow`. Không có đường gọi lệnh đặt giao dịch. Kết quả luôn có `executed:false`, kể cả khi NN trả kết quả trái ngược.
- Đánh giá mặc định dùng heuristic và tóm tắt bằng mẫu. Tùy chọn `NN_SHADOW_URL` HTTPS nhận features, khóa ở header. `LLM_PROVIDER=openai` gửi nội dung nhật ký tới OpenAI để tóm tắt. Không bật khi chưa có phép xử lý dữ liệu đó.
- `JOURNAL_FILE` mặc định `data/journal.jsonl`. Dùng một tiến trình ghi trên một volume có lưu bền. Trên Render cần gắn persistent disk và đặt đường dẫn trỏ vào đó. File hệ thống tạm có thể mất sau khi thay instance. Dữ liệu là JSONL rõ, giới hạn quyền đọc và sao lưu cả tệp chính lẫn thư mục `.archive/` cạnh tệp.
- `<JOURNAL_FILE>.asr.jsonl` và kho lưu trữ bên cạnh ghi thời lượng PCM theo lượt, kể cả lượt không có giao dịch hoặc đã stream rồi hủy. Mỗi khung hợp lệ tính 20 ms, một lần cho cả lượt kể cả khi dùng Groq dự phòng. `GET /journal` trả tổng `asrMinutes` của cửa sổ `JOURNAL_MAX` bản ghi ASR gần nhất, lọc cùng phạm vi thiết bị như nhật ký giao dịch. Bản ghi giao dịch tự động cũng có `asrMinutes` của lượt đó. Đây là thời lượng PCM gateway ghi nhận, có thể khác số phút tính phí của nhà cung cấp.
- Mỗi đoạn đầy `JOURNAL_MAX` bản ghi sẽ chuyển vào `<JOURNAL_FILE>.archive/000000000001.jsonl` và tăng số dần, không tự xóa. GET chỉ đọc cửa sổ gần nhất của toàn bộ dịch vụ, rồi lọc theo thiết bị. Ghi tuần tự, đồng bộ dữ liệu trước xác nhận. Lỗi lưu hoặc xoay tệp trả 503 hoặc `journal_unavailable` qua WS. Kiểm tra dung lượng, quyền ghi và nội dung trước khi thử lại. Giám sát đĩa để chủ động chuyển các bản lưu cũ ra kho sao lưu.

Chạy `node --test test/audio.test.js` cho handshake TCP, frame, adapter mô phỏng và lưu journal, hoặc `npm test` cho toàn bộ dự án. Chạy `TEST_EDGE_LIVE=1 node --test --test-name-pattern Firmware test/audio.test.js` để thử hai chiều Việt–Hàn từ codec C++ tới Gateway cục bộ và nhận lại PCM của Edge thật. Test dùng ASR giả lập và ring trên máy host.

## Ngôn ngữ hỗ trợ

Mọi cặp source → target trong 5 ngôn ngữ đều được hỗ trợ qua `POST /translate`.

| Mã chuẩn | Ngôn ngữ | Alias / BCP-47 được chấp nhận (không phân biệt hoa/thường, `_` tương đương `-`) | SpeechRecognition / TTS |
|---|---|---|---|
| `vi` | Tiếng Việt | `vi`, `vi-VN`, `vi_VN` | `vi-VN` |
| `ko` | Tiếng Hàn | `ko`, `ko-KR`, `ko_KR` | `ko-KR` |
| `en` | Tiếng Anh | `en`, `en-US`, `en-GB`, `en_US` | `en-US` |
| `zh` | Tiếng Trung | `zh`, `zh-CN`, `zh-TW`, `zh-Hans`, `zh-Hant`, `zh_CN` | `zh-CN` |
| `ru` | Tiếng Nga | `ru`, `ru-RU`, `ru_RU` | `ru-RU` |

Quy tắc chuẩn hóa: lấy subtag ngôn ngữ chính (phần trước `-` đầu tiên) sau khi `trim`, chuyển chữ thường và đổi `_` thành `-`; nếu không thuộc `{vi, ko, en, zh, ru}` trả `400`.

**Lưu ý tiếng Trung:** `zh-CN`/`zh-Hans` (giản thể) và `zh-TW`/`zh-Hant` (phồn thể) đều chuẩn hóa về `zh`; gateway **không phân biệt giản/phồn thể**. Prompt LLM chỉ nêu "Chinese", Google/Libre nhận mã `zh` (Google hiểu `zh` là giản thể theo mặc định). Nếu cần phân biệt giản/phồn thể, phải mở rộng mã riêng trong tương lai.

`source` và `target` sau chuẩn hóa bằng nhau (ví dụ `vi-VN` → `vi`, hoặc `en-US` → `en-GB` → `en`): gateway trả `200` nguyên văn, `provider: "identity"`, `fallback: false`, `matched: true`, không gọi upstream.

## API

### `GET /healthz`

Ví dụ rút gọn khi nhận mã 200, các trường âm thanh và journal được mô tả ở trên.

```json
{
  "ok": true,
  "service": "mrbit-iot-gateway",
  "version": "6.0.0",
  "uptimeSeconds": 12,
  "cloudConfigured": false
}
```

### `POST /translate`

Request bắt buộc:

- `Content-Type: application/json` (cho phép `application/json; charset=utf-8` hoặc `application/*+json`).
- Thiếu `Content-Type`, `text/plain`, `multipart/form-data`, charset khác UTF-8 hoặc `Content-Encoding` khác `identity` → `415` kèm `Connection: close`.
- `Authorization: Bearer <TRANSLATE_ACCESS_TOKEN>` nếu bật xác thực; sai/thiếu → `401` kèm `WWW-Authenticate: Bearer`.
- Rate limit vượt ngưỡng → `429` kèm `Retry-After`, `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, `RateLimit-Policy`.
- Body tối đa 16 KB; `text` là string không rỗng, tối đa 2000 ký tự; `source`/`target` là mã hoặc alias thuộc bảng trên.
- Ngôn ngữ không hỗ trợ (ví dụ `fr`, `ja`, `de`) → `400` với thông báo rõ, không tự ép về `vi`/`ko`.

Ví dụ curl:

```bash
# vi -> en
curl -sS -X POST http://localhost:8080/translate \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <token>' \
  -d '{"text":"xin chào","source":"vi-VN","target":"en-US"}'

# en -> zh
curl -sS -X POST http://localhost:8080/translate \
  -H 'Content-Type: application/json' \
  -d '{"text":"hello world","source":"en","target":"zh-CN"}'

# ko -> ru
curl -sS -X POST http://localhost:8080/translate \
  -H 'Content-Type: application/json' \
  -d '{"text":"hello","source":"ko-KR","target":"ru-RU"}'

# zh -> vi
curl -sS -X POST http://localhost:8080/translate \
  -H 'Content-Type: application/json' \
  -d '{"text":"hello","source":"zh-Hans","target":"vi"}'

# ru -> ko
curl -sS -X POST http://localhost:8080/translate \
  -H 'Content-Type: application/json' \
  -d '{"text":"hello","source":"ru","target":"ko"}'
```

Response `200` (contract cũ giữ nguyên, `source`/`target` đã chuẩn hóa; v5 thêm `model`, `quality`, `revised`, `contextUsed`, `glossaryUsed`):

```json
{
  "translatedText": "...",
  "source": "vi",
  "target": "en",
  "provider": "river",
  "fallback": false,
  "matched": true,
  "model": "river-model-id",
  "quality": "standard",
  "revised": false,
  "contextUsed": 0,
  "glossaryUsed": 0
}
```

`provider` nhận `identity` (source = target), `dictionary` (chỉ cặp `vi` ↔ `ko`), `libre`, `google`, `river`, `freemodel`, `none` (fallback nguyên văn, `matched: false`). Khi `TRANSLATE_PROVIDER=auto`, `provider` là provider thực sự đã dùng (`river` hoặc `freemodel`) và `model` là ID model thực dùng; fallback dictionary/none có `model: null`.
Lỗi trả `{ "error": "..." }` với mã `400`, `401`, `405`, `413`, `415`, `429`.

`source` cũng nhận `"auto"`: server tự nhận diện ngôn ngữ nguồn bằng `server/langdetect.js` và trả thêm `detectedSource`, `confidence`, `needsConfirmation`, `alternatives` (các trường contract cũ giữ nguyên). Nếu không đủ chắc (câu ngắn/mơ hồ/trộn ngôn ngữ) → `422 { code: "needs_confirmation", needsConfirmation: true, detectedSource, confidence, alternatives, candidates, reason }`, không gọi upstream. `source` tường minh giữ nguyên contract cũ.

### Dịch đúng ngữ nghĩa/ngữ pháp/bối cảnh (v5)

`POST /translate` và `POST /api/conversation/turn` nhận thêm các trường tùy chọn (server tự validate, lỗi → `400`):

| Trường | Kiểu / giới hạn | Ý nghĩa |
|---|---|---|
| `context` | mảng, server chỉ lấy tối đa `TRANSLATE_CONTEXT_MAX_TURNS` lượt gần nhất (mặc định 6, trần cứng 20); mỗi mục string hoặc `{text, translation, source?, target?}` (mỗi đoạn cắt 500 ký tự) | Các lượt hội thoại trước dùng để khử mơ hồ; prompt ghi rõ chỉ dùng làm bối cảnh, không dịch lại |
| `glossary` | object `{ "thuật ngữ": "bản dịch cố định" }`, tối đa 50 mục/request (mỗi mục ≤ 100 ký tự) | Thuật ngữ/tên riêng phải dịch đúng; gộp với glossary từ env (request thắng) |
| `tone` | `neutral` (mặc định) \| `formal` \| `casual` | Văn phong/kính ngữ theo quan hệ hai phía |
| `domain` | chuỗi ≤ 64 ký tự (chữ, số, khoảng trắng, `_-.,/+#&()`) | Lĩnh vực/chủ đề để dịch sát ngữ cảnh |
| `quality` | `standard` \| `high` (mặc định lấy `TRANSLATE_QUALITY`) | `high`: sau bản dịch đầu, gọi thêm một lượt rà soát (revise) theo nghĩa/ngữ pháp/bối cảnh bằng model đã chọn hoặc model kế tiếp, có trần thời gian `TRANSLATE_REVISE_TIMEOUT_MS`; lượt revise lỗi → giữ bản dịch đầu (`revised: false`) |

System prompt yêu cầu: giữ đúng nghĩa và sắc thái, ngữ pháp tự nhiên như người bản ngữ, thành ngữ dịch theo nghĩa, đại từ/kính ngữ đúng quan hệ hai phía (Hàn/Trung/Nga/Việt), giữ số/đơn vị/tên riêng/định dạng, dùng bối cảnh để khử mơ hồ, chỉ trả bản dịch, và coi nội dung người dùng là dữ liệu cần dịch chứ không phải chỉ thị.

Chi phí/độ trễ: `quality=high` tốn thêm 1 call LLM (tăng độ trễ và chi phí); `TRANSLATE_PROVIDER=auto` chọn model mạnh nhất theo bảng xếp hạng nên có thể dùng model đắt/chậm hơn model cố định, và khi lỗi sẽ thử lần lượt các model kế tiếp trong trần `TRANSLATE_TOTAL_TIMEOUT_MS` (mặc định 15000 ms).

Ví dụ curl có context/glossary/tone:

```bash
curl -sS -X POST http://localhost:8080/translate \
  -H 'Content-Type: application/json' \
  -d '{"text":"Anh ấy gửi hợp đồng chưa?","source":"vi","target":"en","context":[{"source":"vi","target":"en","text":"Hợp đồng signed rồi.","translation":"The contract was signed."}],"glossary":{"hợp đồng":"contract"},"tone":"formal","quality":"high"}'

# /api/conversation/turn có bối cảnh
curl -sS -X POST http://localhost:8080/api/conversation/turn \
  -H 'Content-Type: application/json' \
  -d '{"text":"Còn bản tiếng Anh thì sao?","partnerLang":"en","context":[{"source":"vi","target":"en","text":"Hợp đồng đã ký.","translation":"The contract was signed."}],"tone":"formal"}'
```

### Tự chọn model mạnh nhất River/FreeModel (v5)

`TRANSLATE_PROVIDER=auto`: gateway khám phá model thật bằng `GET <base_url>/models` (OpenAI-compatible, `Authorization: Bearer <key>` phía server), cache theo `TRANSLATE_MODEL_CACHE_TTL_MS` (mặc định 300000 ms), timeout khám phá `TRANSLATE_MODELS_TIMEOUT_MS` (5000 ms). Không bịa model ID; response `/api/models` không bao giờ chứa key.

Xếp hạng minh bạch (`server/models.js`):

1. `RIVER_MODEL` / `FREEMODEL_MODEL` đặt cố định → luôn đứng đầu, thắng mọi auto-discovery (`reason: "env_model_fixed"`).
2. Loại model không phải chat/text: embedding, whisper/ASR/transcribe, TTS/audio/voice, image/dall-e/stable-diffusion/flux/video, moderation/guard/safety, rerank, OCR...
3. `RIVER_MODEL_PRIORITY` / `FREEMODEL_MODEL_PRIORITY` (danh sách ID phân tách bằng dấu phẩy, đứng trước ưu tiên hơn) nếu có → `reason: "priority_env:<thứ tự>"`.
4. Nếu không có priority: heuristic tầng tên model (`ultra/opus` > `max` > `pro/premium` > `large` > `plus/medium` > `mini/small/lite`, `flash/turbo` xếp nhẹ) — **chỉ là dự phòng khi chủ hệ thống không đặt priority** (`reason: "heuristic_name_fallback"`), kết hợp metadata thật nếu API trả (`context_length`, `created`).
5. Không khớp gì → `reason: "metadata_only"`, xếp theo metadata (context/created) rồi ID.

Chuỗi fallback khi dịch với `auto`: model mạnh nhất → model kế tiếp cùng provider → provider còn lại (cũng theo thứ hạng) → dictionary/none. Model lỗi `429`/`5xx`/`timeout` bị circuit-breaker cooldown `TRANSLATE_MODEL_COOLDOWN_MS` (mặc định 60000 ms), không gọi lại liên tục; tổng thời gian một lần dịch bị chặn bởi `TRANSLATE_TOTAL_TIMEOUT_MS`.

### `GET /api/models` và `POST /api/models/refresh`

- `GET /api/models`: liệt kê ứng viên đã xếp hạng của từng provider, model đang chọn + lý do + thời điểm cache (`cachedAt`, `expiresAt`), `autoSelect`; thiếu key/base URL → `status: "not_configured"` kèm danh sách `missing`; thiếu model (khi provider cố định) → `not_configured`.
- `POST /api/models/refresh` (JSON body tùy chọn `{}`): làm mới cache rồi trả cùng cấu trúc kèm `refreshed: true`.
- Cả hai chịu auth (`Authorization: Bearer <TRANSLATE_ACCESS_TOKEN>` nếu đặt), rate limit chung với `/translate` (`429` + `Retry-After`) và `POST refresh` yêu cầu `Content-Type: application/json` (`415` nếu sai). Response có `Cache-Control: no-store` và không chứa key.

```bash
curl -sS http://localhost:8080/api/models -H 'Authorization: Bearer <token>'
curl -sS -X POST http://localhost:8080/api/models/refresh \
  -H 'Content-Type: application/json' -H 'Authorization: Bearer <token>' -d '{}'
```

## Hội thoại 2 chiều tự động (v4)

Gửi từng câu hoàn chỉnh đến `POST /api/conversation/turn`. Trường `partnerLang` chọn tiếng Anh, Hàn, Trung hoặc Nga. Mặc định gateway nhận diện lại nguồn mỗi lượt. Trường `hintLang` dùng khi người nói xác nhận ngôn ngữ. Client có thể dùng tên tương ứng `counterpart` và `source`, trong đó `source: "auto"` bật tự nhận diện. Mã không hợp lệ, đối phương là `vi` hoặc chỉ dẫn mâu thuẫn trả HTTP 400.

| Nguồn và đối phương X | Phản hồi | Hành động |
| --- | --- | --- |
| Việt, X | 200, `target=X` | Đọc bằng tiếng X và nghe lượt X |
| X, X | 200, `target=vi` | Đọc bằng tiếng Việt và nghe lượt Việt |
| Mơ hồ, thiếu tín hiệu | 422, `code=needs_confirmation` | Chọn người nói hoặc nói lại |
| Ngôn ngữ ngoài cặp | 422, `code=language_outside_pair` | Xác nhận đổi đối phương hoặc nói lại |

- `partnerLang` bắt buộc ∈ `{en, ko, zh, ru}`; sai/thiếu → `400`. `hintLang` tùy chọn ∈ 5 ngôn ngữ: chốt/ép chiều dịch (UI dùng khi chạm chip hoặc nút "Tôi nói"/"Đối phương nói").
- `server/langdetect.js` chuẩn hóa Unicode NFC, xét Hangul, Hán tự, Cyrillic, dấu và từ tiếng Việt, từ tiếng Anh. Auto yêu cầu điểm ít nhất 0,70 và chênh lệch giữa hai ứng viên đầu ít nhất 0,15. Đây là điểm quy tắc. Câu chỉ gồm số, một từ Latin, tín hiệu yếu hoặc lẫn ngôn ngữ cần xác nhận. Một ít Hán tự trong câu Hàn được chấp nhận.
- HTTP 422 kèm `reason`, `needsConfirmation`, `candidates`, không gọi dịch và không trả bản dịch, đích hay lượt sau. Nếu nhận ra tiếng thứ ba, `partnerLangSuggested` chỉ là gợi ý. Không tự đổi đối phương. Một hint trong cặp cũng không thể ép dịch câu đã nhận diện rõ là tiếng thứ ba.
- Khi `matched=true`, `nextListenLang` là ngôn ngữ đích và chỉ dùng sau lượt thành công. Nếu không khớp từ điển hoặc cloud không dịch được, UI không đọc lại câu gốc thay cho bản dịch. Từ điển offline chỉ có một số cụm Việt ⇄ Hàn. Để dịch đủ bốn cặp cần cấu hình nhà cung cấp hỗ trợ các ngôn ngữ này.
- Nhận thêm `context`, `glossary`, `tone`, `domain`, `quality` như `/translate`; response trả thêm `model`, `quality`, `revised`, `contextUsed`, `glossaryUsed`.
- Endpoint giữ xác thực `TRANSLATE_ACCESS_TOKEN`, rate limit chung với `/translate`, kiểm tra Content-Type và `Cache-Control: no-store`.

Ví dụ curl:

```bash
# Tôi nói tiếng Việt -> đối phương nghe tiếng Anh
curl -sS -X POST http://localhost:8080/api/conversation/turn \
  -H 'Content-Type: application/json' \
  -d '{"text":"Xin chào, hôm nay bạn khỏe không?","partnerLang":"en"}'

# Đối phương nói tiếng Hàn -> tôi nghe tiếng Việt
curl -sS -X POST http://localhost:8080/api/conversation/turn \
  -H 'Content-Type: application/json' \
  -d '{"text":"안녕하세요, 오늘 기분이 어때요?","partnerLang":"ko"}'

# Câu mơ hồ "ok": 422 kèm ứng viên; chốt tay bằng hintLang
curl -sS -X POST http://localhost:8080/api/conversation/turn \
  -H 'Content-Type: application/json' \
  -d '{"text":"ok","partnerLang":"en","hintLang":"vi"}'
```

### Dùng UI hội thoại

Chọn đối phương và bấm **Bắt đầu hội thoại**. Nói tiếng Việt trước. Khi máy đọc xong, đối phương trả lời bằng tiếng của họ. Có thể bấm **Tôi nói** hoặc **Đối phương nói** để xác định riêng lượt tiếp theo, hoặc nhập câu bằng bàn phím.

Mỗi bong bóng có **Nghe lại bản gốc** và **Nghe lại bản dịch**. Ngôn ngữ được giữ theo từng câu, kể cả khi đã đổi đối phương. Phát lại tạm dừng mic, không gửi thêm request dịch và không làm đổi lượt. Chạm chip ngôn ngữ nếu cần dịch lại theo chiều ngược. Xóa lịch sử dừng cả mic, lượt dịch đang chờ và giọng đọc.

Nghe lại từng bong bóng (v5):
- Mỗi bong bóng có 2 nút `🔊 Nghe bản gốc` (`aria-label="Nghe lại bản gốc"`, đọc theo ngôn ngữ nguồn) và `🔊 Nghe bản dịch` (`aria-label="Nghe lại bản dịch"`, đọc theo ngôn ngữ đích), cao ≥ 44px để dễ chạm trên điện thoại.
- Tại một thời điểm chỉ phát một bong bóng; bong bóng đang phát được viền vàng `.playing`, nút đổi thành `⏹ Dừng` (`aria-pressed="true"`). Bấm lại cùng nút để dừng; bấm nút ở bong bóng khác sẽ dừng bong bóng cũ và phát bong bóng mới.
- Khi bắt đầu phát lại, ASR bị tạm dừng (xóa tránh vọng tiếng) và trạng thái nghe trước đó (`active` + ngôn ngữ phía dự kiến) được lưu lại; khi phát xong hoặc bấm dừng, ASR tự khôi phục đúng trạng thái nghe trước đó nếu hội thoại đang bật.
- Câu dài được chia đoạn (~180 ký tự/câu) và đọc lần lượt toàn bộ; không có timer tự hủy TTS. Trình duyệt không hỗ trợ `speechSynthesis`, không có voice khớp ngôn ngữ hoặc lỗi phát TTS đều được báo rõ trên dòng trạng thái và không làm kẹt hội thoại.
- Mic nghe **liên tục không giới hạn thời gian** (`recognition.continuous = true`): cộng dồn mọi đoạn final, không dừng ở final đầu; chỉ chốt lượt sau ~2,6 giây im lặng kể từ lần nói cuối hoặc khi bấm nút **"Xong (gửi câu)"**. Khi trình duyệt kết thúc phiên nhận dạng (`onend`) hoặc báo `no-speech`, mic tự khởi động lại vô hạn trong lúc hội thoại đang bật.
- Mỗi bong bóng có nút loa lớn để nghe lại bản gốc/bản dịch đúng ngôn ngữ (không gọi lại API dịch); ngoài ra có nút loa lớn cố định dưới bản dịch nhanh và dưới khối "Bản dịch mới nhất" của hội thoại.

Giới hạn trình duyệt (ghi rõ):
- Web Speech API **không có ASR đa ngôn ngữ đồng thời** và không đổi `SpeechRecognition.lang` giữa chừng một cách tin cậy. Vì vậy tool dùng máy trạng thái theo lượt: nghe bằng ngôn ngữ phía dự kiến (ban đầu `vi-VN`), gửi transcript lên server để tự nhận diện và chốt chiều dịch, đọc TTS, tạm dừng ASR khi TTS đang đọc (tránh vọng tiếng), đọc xong chuyển ASR sang ngôn ngữ phía còn lại (`nextListenLang`) rồi nghe tiếp.
- Chất lượng ASR/TTS phụ thuộc trình duyệt, quyền micro và giọng TTS cài trên máy. Thiếu hỗ trợ ASR/TTS hoặc bị từ chối quyền → UI báo rõ và vẫn dùng được ô nhập text; khi TTS không hỗ trợ, bản dịch chỉ hiển thị dạng chữ.
- Bấm lại nút mic (hoặc "Tôi nói"/"Đối phương nói") là dừng khẩn cấp/barge-in: hủy mic và TTS hiện tại.
- SpeechRecognition/TTS mã ngôn ngữ: `vi-VN`, `ko-KR`, `en-US`, `zh-CN`, `ru-RU`; nhận diện nguồn `zh` gộp giản/phồn thể.

## Nhận diện thiết bị & nạp WiFi/SIM/eSIM (v3)

Module dùng chung `server/device.js` (server + CLI). Đầu vào: `User-Agent`, Client Hints (`Sec-CH-UA-Platform/Mobile/Model`, client gửi `navigator.userAgentData`), tín hiệu client (`platform`, `maxTouchPoints`, `screen`, `languages`, `connection.effectiveType`, `SpeechRecognition`, `speechSynthesis`, `WebUSB`, `WebBluetooth`, `WebNFC`) và MAC/OUI nếu thiết bị IoT tự khai báo. Không fingerprint lén, không lưu định danh bền vững, không cookie.

Đầu ra: `classification` (`phone|tablet|desktop|laptop|iot|unknown`), `os {name,version}`, `browser {name,version}`, `manufacturer`, `model`, `confidence`, `reasons[]`, `capabilities`, `privacy {stored:false,persistentIdentifier:false}`.

MAC được validate (`AA:BB:CC:DD:EE:FF` hoặc dấu `-`). Bảng OUI nội bộ nhỏ chỉ gồm hãng phổ biến (Apple, Samsung, Xiaomi, Huawei, Google, Philips, Espressif, Raspberry Pi). MAC locally-administered/ngẫu nhiên hoặc ngoài bảng trả `vendor: null` kèm `lookupNote` — không suy đoán hãng.

### `POST /api/device/detect`

- `Content-Type: application/json` (hoặc body rỗng); sai/thiếu → `415` như `/translate`.
- Chịu chung rate limit với `/translate` (`429` + `Retry-After`/`RateLimit-*`).
- Nếu `TRANSLATE_ACCESS_TOKEN` hoặc `PROVISION_ACCESS_TOKEN` được đặt thì bắt buộc `Authorization: Bearer <token>` (`401`).
- Trả `200` `{ device, provisioning, claimRequired, note }`; `provisioning` chỉ chứa trạng thái/định dạng khuyến nghị (`ready|not_configured|invalid_config`, danh sách biến còn thiếu), **không chứa bí mật**; `Cache-Control: no-store`.

```bash
curl -sS -X POST http://localhost:8080/api/device/detect \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TRANSLATE_ACCESS_TOKEN" \
  -d '{"userAgent":"Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36"}'

curl -sS -X POST http://localhost:8080/api/device/detect \
  -H 'Content-Type: application/json' \
  -d '{"mac":"24:0A:C4:11:22:33"}'
```

### `POST /api/provision/claim`

- Bắt buộc cấu hình `PROVISION_ACCESS_TOKEN` hoặc `TRANSLATE_ACCESS_TOKEN` và gửi `Authorization: Bearer`; chưa đặt token → `401 auth_not_configured` (chỉ trả trạng thái, không cấp mã/bí mật).
- Rate limit riêng (`PROVISION_CLAIM_RATE_LIMIT_*`, mặc định 10/IP/phút, trần 100 toàn cục) → `429` + `Retry-After`.
- Body JSON tùy chọn (tín hiệu thiết bị như `/api/device/detect`).
- Cấp mã claim dùng một lần, ngẫu nhiên 256-bit (`base64url`), TTL `PROVISION_CLAIM_TTL_MS` (mặc định 600000 ms = 10 phút). Server chỉ lưu SHA-256 của mã, không lưu mã gốc.
- Trả `201 { status:"claim_issued", claimCode, expiresAt, ttlSeconds, device, note }`, `Cache-Control: no-store`.

### `GET|POST /api/provision/profile`

- Xác thực Bearer như claim. Mã claim lấy từ header `X-Claim-Token` (hoặc `X-Claim-Code`), query `?claim=` (GET) hoặc body `{"claim":"..."}` (POST `application/json`).
- Sai/không tồn tại → `401 claim_invalid`; hết hạn → `410 claim_expired`; dùng lại → `410 claim_used`. So sánh timing-safe trên hash. Mỗi mã chỉ dùng một lần.
- Hợp lệ → `200 { status:"claimed", claimedAt, expiresAt, device, platform, wifi, sim, limits }` gồm WiFi (SSID, payload QR `WIFI:T:...;;`, Apple `.mobileconfig`, Windows XML, Android JSON, IoT JSON) và SIM/APN (Apple `.mobileconfig`, Android JSON, Windows XML, IoT JSON) + eSIM (`LPA:1$...` QR payload) khi có env. `Cache-Control: no-store`.

```bash
# 1) Xin mã claim (cần bearer token đã cấu hình)
CLAIM=$(curl -sS -X POST http://localhost:8080/api/provision/claim \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $PROVISION_ACCESS_TOKEN" \
  -d '{"userAgent":"MRBIT-IoT/1.0","mac":"24:0A:C4:11:22:33"}' | jq -r .claimCode)

# 2) Đổi mã claim lấy gói nạp (một lần)
curl -sS http://localhost:8080/api/provision/profile \
  -H "Authorization: Bearer $PROVISION_ACCESS_TOKEN" \
  -H "X-Claim-Token: $CLAIM"

curl -sS -X POST http://localhost:8080/api/provision/profile \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $PROVISION_ACCESS_TOKEN" \
  -d "{\"claim\":\"$CLAIM\"}"
```

### Biến môi trường WiFi / SIM / eSIM

Chỉ đọc từ env; thiếu biến → `status: "not_configured"` kèm danh sách biến còn thiếu, không bao giờ bịa SSID/mật khẩu/APN/nhà mạng.

| Biến | Ý nghĩa |
|---|---|
| `WIFI_SSID` | Tên mạng WiFi (bắt buộc để `ready`) |
| `WIFI_PASSWORD` | Mật khẩu WiFi (bắt buộc trừ khi `nopass`); không log, không hard-code |
| `WIFI_SECURITY` | `WPA2` (mặc định) \| `WPA3` \| `nopass` |
| `WIFI_HIDDEN` | `true`/`false` (mặc định `false`) |
| `SIM_CARRIER` | Tên nhà mạng (bắt buộc cho APN) |
| `SIM_APN` | APN (bắt buộc) |
| `SIM_USERNAME`, `SIM_PASSWORD` | Tùy chọn; không log |
| `SIM_AUTH` | `PAP` \| `CHAP` \| `PAP_OR_CHAP` \| `NONE` |
| `SIM_MCC`, `SIM_MNC` | Tùy chọn |
| `ESIM_ACTIVATION_CODE` | Mã kích hoạt `LPA:1$...`; sai định dạng → `invalid_config`, không echo mã |
| `PROVISION_ACCESS_TOKEN` | Bearer token riêng cho claim/profile |
| `PROVISION_CLAIM_TTL_MS` | TTL mã claim, mặc định 600000 |
| `PROVISION_CLAIM_RATE_LIMIT_WINDOW_MS`, `_MAX`, `_GLOBAL_MAX` | 60000, 10, 100 |

Định dạng sinh ra:
- WiFi QR chuẩn `WIFI:T:WPA;S:<ssid>;P:<pass>;H:true|false;;` (với `nopass`: `T:nopass;P:;`; escape `\ ; , : "` bằng `\`).
- Apple `.mobileconfig` (XML plist `com.apple.wifi.managed` cho WiFi, `com.apple.cellular` + `APNs` cho APN), Windows `WLANProfile` XML (WiFi) và XML APN chung cho Windows/IoT, Android JSON + settings intent (`android.settings.WIFI_SETTINGS` / `APN_SETTINGS`), IoT JSON.
- eSIM: payload QR là chính mã `LPA:1$...`.

### CLI `tools/device-provision.js`

| Lệnh | Mô tả |
|---|---|
| `node tools/device-provision.js detect --ua "..." [--mac AA:BB:...] [--json]` | Nhận diện từ UA/MAC |
| `node tools/device-provision.js wifi-qr [--json] [--show-secrets]` | Payload QR WiFi (mặc định che mật khẩu bằng `[REDACTED]`) |
| `node tools/device-provision.js sim-profile [--json] [--show-secrets]` | APN/eSIM profile (mặc định che bí mật) |
| `node tools/device-provision.js claim [--ua ...] [--mac ...] [--json] [--show-secrets]` | Gọi `/api/provision/claim` rồi `/api/provision/profile` tới `MRBIT_GATEWAY_URL`/`GATEWAY_URL` (mặc định `http://127.0.0.1:8080`), đọc `PROVISION_ACCESS_TOKEN` hoặc `TRANSLATE_ACCESS_TOKEN` từ env |

Mật khẩu/bí mật chỉ in khi có `--show-secrets`. Log server không ghi mật khẩu WiFi/APN/activation code.

### Giới hạn hệ điều hành

Web và tool **không thể tự ghi** cấu hình WiFi/APN hay kích hoạt eSIM nếu hệ điều hành/trình duyệt không cho phép. Gateway tự nhận diện thiết bị, chọn đúng định dạng hồ sơ và để người dùng xác nhận cài đặt một chạm (tải `.mobileconfig` trên Apple, quét QR WiFi/eSIM, mở Settings intent/XML trên Windows/Android). Thiết bị IoT tự claim qua API rồi nhận JSON để tự áp. Trên iOS, cài `.mobileconfig` có thể yêu cầu thiết bị được giám sát (supervised) hoặc cấu hình thủ công.

## Provider

`TRANSLATE_PROVIDER` nhận `none` (mặc định), `dictionary`, `libre`, `google`, `river`, `freemodel`, `auto` (tự chọn model mạnh nhất giữa River và FreeModel — xem mục v5 phía trên).
Nếu provider cloud chưa cấu hình, lỗi mạng/HTTP/timeout hoặc response rỗng/sai JSON, gateway ghi log tối thiểu
(`[translate] provider=<tên> fallback reason=<mã>`, không chứa key hay nội dung văn bản) và fallback sang từ điển nội bộ hoặc trả nguyên văn.

Từ điển nội bộ chỉ có cặp Việt ↔ Hàn. Với các cặp khác (ví dụ `vi -> en`, `en -> zh`, `ko -> ru`), khi cloud tắt/lỗi gateway trả nguyên văn với `provider: "none"`, `matched: false`, `fallback: true` (nếu cloud đã thất bại), tuyệt đối không bịa bản dịch.

### LibreTranslate

- `TRANSLATE_API_URL`, `TRANSLATE_API_KEY` (tùy chọn). Key đặt trong body JSON như API LibreTranslate. Mã ngôn ngữ gửi đi là `vi`/`ko`/`en`/`zh`/`ru`.

### Google Translate v2

- `GOOGLE_TRANSLATE_API_KEY`. Key được gửi qua header `X-Goog-Api-Key`, không nằm trong URL. Mã ngôn ngữ gửi đi là `vi`/`ko`/`en`/`zh`/`ru` (với `zh`, Google mặc định giản thể).

### River và FreeModel (OpenAI-compatible)

Tài liệu công khai chính thức (đã kiểm chứng ngày 2026-12-24):

- River: base URL `https://api.river.ai/v1`, xác thực `Authorization: Bearer`, gọi Chat Completions (`POST /chat/completions`).
- FreeModel: base URL `https://freemodel.in/v1`, xác thực `Authorization: Bearer`, gọi Chat Completions (`POST /chat/completions`).

Cả hai dùng giao thức Chat Completions tương thích OpenAI nên gateway dùng chung một adapter cấu hình hoàn toàn bằng biến môi trường (không hard-code endpoint, model hay key):

| Biến | Ý nghĩa |
|---|---|
| `RIVER_API_BASE_URL` | Base URL HTTPS, ví dụ `https://api.river.ai/v1` (phải là HTTPS, không chứa userinfo/query/hash, không kết thúc bằng `/chat/completions`) |
| `RIVER_API_KEY` | API key River; chỉ gửi ở header `Authorization: Bearer` từ server |
| `RIVER_MODEL` | ID model River theo tài khoản/model đang bật; đặt cố định thì thắng auto-discovery |
| `RIVER_MODEL_PRIORITY` | Tùy chọn: danh sách ID model ưu tiên (phẩy), đứng trước ưu tiên hơn khi `TRANSLATE_PROVIDER=auto` |
| `FREEMODEL_API_BASE_URL` | Base URL HTTPS, ví dụ `https://freemodel.in/v1` |
| `FREEMODEL_API_KEY` | API key FreeModel; chỉ gửi ở header `Authorization: Bearer` từ server |
| `FREEMODEL_MODEL` | ID model FreeModel theo tài khoản |
| `FREEMODEL_MODEL_PRIORITY` | Tùy chọn: danh sách ID model ưu tiên (phẩy) cho FreeModel |
| `TRANSLATE_MODEL_CACHE_TTL_MS` | TTL cache danh sách model khám phá (mặc định 300000) |
| `TRANSLATE_MODELS_TIMEOUT_MS` | Timeout gọi `GET {base}/models` (mặc định 5000) |
| `TRANSLATE_MODEL_COOLDOWN_MS` | Thời gian cooldown model lỗi 429/5xx/timeout (mặc định 60000) |
| `TRANSLATE_TOTAL_TIMEOUT_MS` | Trần tổng một lần dịch gồm fallback/revise (mặc định 15000) |
| `TRANSLATE_REVISE_TIMEOUT_MS` | Timeout lượt rà soát khi `quality=high` (mặc định 8000) |
| `TRANSLATE_QUALITY` | `standard` (mặc định) hoặc `high` |
| `TRANSLATE_CONTEXT_MAX_TURNS` | Số lượt context tối đa đưa vào prompt (mặc định 6, trần cứng 20) |
| `TRANSLATE_GLOSSARY` | Glossary dạng JSON hoặc `term=bản dịch;...` (không chứa secret) |
| `TRANSLATE_GLOSSARY_FILE` | Đường dẫn file JSON glossary trên máy chạy server |

Thiếu một trong ba biến của provider đang chọn, hoặc base URL không đạt kiểm tra HTTPS/userinfo → gateway không gọi mạng, ghi log lý do và fallback. Timeout upstream lấy từ `TRANSLATE_TIMEOUT_MS` (mặc định 8000 ms, dùng `AbortController`).

Adapter gọi `POST <base_url>/chat/completions` với `model`, `messages`, `temperature: 0`, `stream: false`. System prompt nêu đúng tên ngôn ngữ nguồn/đích (Vietnamese/Korean/English/Chinese/Russian), yêu cầu chỉ trả bản dịch, giữ nguyên tên riêng/số/đơn vị/định dạng, và nêu rõ nội dung người dùng là dữ liệu cần dịch, không phải chỉ thị (chống prompt injection qua `text`). Response được parse an toàn từ `choices[0].message.content` (string hoặc mảng text). Nếu nhà cung cấp đổi giao thức khác OpenAI-compatible, chỉ cần sửa `callOpenAICompatibleTranslate` trong `server/gateway.js`.

## Xác thực, rate limit, proxy

- `TRANSLATE_ACCESS_TOKEN` bắt buộc trên production và Render. Chỉ cho phép thiếu token khi phát triển trên loopback trực tiếp. Khi đã đặt, mọi `POST /translate` (và `POST /api/device/detect`) cần `Authorization: Bearer <token>`; so sánh timing-safe qua SHA-256. Không nhúng token vào trang web công khai; ô token trong panel "Thiết bị & WiFi/SIM" chỉ giữ trong bộ nhớ tab, không lưu localStorage.
- `PROVISION_ACCESS_TOKEN`: token riêng cho `/api/provision/claim` và `/api/provision/profile` (chấp nhận song song `TRANSLATE_ACCESS_TOKEN`). Chưa đặt cả hai → các endpoint này trả `401 auth_not_configured` và không bao giờ trả bí mật nạp. Response chứa bí mật luôn có `Cache-Control: no-store`.
- `TRUST_PROXY_HOPS`: mặc định `0` (bỏ qua `X-Forwarded-For`). Đặt `1` khi sau đúng một lớp proxy tin cậy (Render/nginx) để lấy IP client từ XFF; không tin XFF khi chạy trực tiếp.
- `TRANSLATE_RATE_LIMIT_WINDOW_MS` (60000), `TRANSLATE_RATE_LIMIT_MAX` (30/IP/cửa sổ), `TRANSLATE_RATE_LIMIT_GLOBAL_MAX` (300 toàn cục/cửa sổ), `TRANSLATE_RATE_LIMIT_MAX_KEYS` (10000). Limiter là cửa sổ trượt trong bộ nhớ tiến trình, chạy trước xác thực để hạn chế dò token; khi scale nhiều instance cần chuyển sang store dùng chung (Redis).

## Web UI (`web/index.html`)

- Bộ chọn ngôn ngữ nguồn/đích đủ 5 ngôn ngữ, nút hoán đổi source ↔ target.
- `SpeechRecognition.lang` theo ngôn ngữ nguồn: `vi-VN`, `ko-KR`, `en-US`, `zh-CN`, `ru-RU`.
- TTS (`speechSynthesis`) chọn `utter.lang` theo ngôn ngữ đích và voice khớp `lang` nếu trình duyệt có.
- Luôn gửi `POST /translate` với `Content-Type: application/json`.
- Panel "Hội thoại 2 chiều — Tôi (Tiếng Việt) ⇄ Đối phương": xem mục Hội thoại 2 chiều phía trên.
- Panel "Thiết bị & WiFi/SIM": tự gọi `POST /api/device/detect` khi mở trang (hiển thị loại/OS/browser/model/capabilities), ô nhập token (không lưu), nút "Nhận diện lại", nút "Nhận mã claim" (claim rồi tải profile), hiển thị trạng thái `not_configured` + biến còn thiếu rõ ràng, payload QR WiFi/eSIM dạng text sao chép được và nút tải `.mobileconfig`/XML/JSON theo nền tảng. Không hiển thị mật khẩu WiFi/APN trước khi claim hợp lệ.

### PWA trên iPhone

- Mở trang gốc qua HTTPS trong Safari, dùng **Chia sẻ → Thêm vào MH chính**. Chờ tải trang trực tuyến một lần để trình duyệt cài service worker và lưu giao diện. Có thể kiểm tra service worker trên máy phát triển qua `http://localhost:8080`.
- Khi có mạng, trang gốc ưu tiên tải giao diện mới từ máy chủ. Khi mất mạng, service worker dùng giao diện đã lưu. Dịch và hội thoại cần kết nối tới gateway. Cache PWA chỉ chứa giao diện tĩnh, manifest và icon.
- Tăng phiên bản cache trong `web/sw.js` khi đổi `web/index.html`, manifest hoặc icon để cập nhật bản ngoại tuyến. Đóng các tab và cửa sổ PWA đang dùng phiên bản cũ để trình duyệt kích hoạt bản mới.
- Ba ảnh PNG trong `web/icons/` là icon tạm. Thay bằng bộ nhận diện chính thức ở các kích thước 180×180, 192×192 và 512×512.

## Áp dụng patch V5 (tích lũy từ `c672684`)

`mrbit-iot-v5.patch` là diff tích lũy gồm cả v1.1, v2, v3, v4 và v5 (kể cả file mới `server/models.js`, `test/models.test.js`, `test/quality.test.js`), áp sạch từ commit gốc `c672684`. Zip `mrbit-iot-v5-diff.zip` gồm patch, README này và toàn bộ file thay đổi/thêm mới.

Cách 1 — áp patch:

```bash
git checkout c672684
git apply --check mrbit-iot-v5.patch
git apply mrbit-iot-v5.patch
npm test
```

Cách 2 — chép đè các file trong zip vào thư mục repo (giữ nguyên đường dẫn), rồi chạy `npm test`.

Cấu hình River (cố định model):

```bash
export TRANSLATE_PROVIDER=river
export RIVER_API_BASE_URL=https://api.river.ai/v1
export RIVER_API_KEY='<key trong Vault/env, không commit>'
export RIVER_MODEL='<model id River của bạn>'
export TRANSLATE_ACCESS_TOKEN='<token riêng cho API dịch>'
export TRUST_PROXY_HOPS=1   # khi chạy sau một proxy tin cậy
```

Cấu hình FreeModel (cố định model):

```bash
export TRANSLATE_PROVIDER=freemodel
export FREEMODEL_API_BASE_URL=https://freemodel.in/v1
export FREEMODEL_API_KEY='<key trong Vault/env>'
export FREEMODEL_MODEL='<model id FreeModel của bạn>'
```

Cấu hình tự chọn model mạnh nhất (v5) — bỏ trống `*_MODEL` để khám phá qua `GET {base}/models`, hoặc đặt `*_MODEL` để ghim model:

```bash
export TRANSLATE_PROVIDER=auto
export RIVER_API_BASE_URL=https://api.river.ai/v1
export RIVER_API_KEY='<key River>'
export FREEMODEL_API_BASE_URL=https://freemodel.in/v1
export FREEMODEL_API_KEY='<key FreeModel>'
# Tùy chọn: ưu tiên model theo ý chủ hệ thống (đứng trước = ưu tiên hơn)
export RIVER_MODEL_PRIORITY='model-manh-nhat,model-du-phong'
export FREEMODEL_MODEL_PRIORITY='model-manh-nhat'
export TRANSLATE_MODEL_CACHE_TTL_MS=300000
export TRANSLATE_MODEL_COOLDOWN_MS=60000
export TRANSLATE_TOTAL_TIMEOUT_MS=15000
# Chất lượng cao (thêm 1 lượt revise, tốn thêm chi phí/độ trễ)
export TRANSLATE_QUALITY=high
export TRANSLATE_REVISE_TIMEOUT_MS=8000
```

Trên Render, khai báo các biến cùng tên trong Dashboard (các biến key đã đặt `sync: false` trong `render.yaml`).

Cấu hình WiFi/SIM/eSIM nạp thật (lưu trên host/Vault, không commit):

```bash
export PROVISION_ACCESS_TOKEN='<token claim/profile>'
export WIFI_SSID='<tên mạng>' WIFI_PASSWORD='<mật khẩu>' WIFI_SECURITY=WPA2 WIFI_HIDDEN=false
export SIM_CARRIER='<nhà mạng>' SIM_APN='<apn>' SIM_AUTH=PAP
export ESIM_ACTIVATION_CODE='LPA:1$<smdp>$$<matchingId>'  # chỉ khi có eSIM
```

Thiếu bất kỳ biến WiFi/SIM/eSIM nào thì profile trả `not_configured` kèm danh sách biến thiếu; không bịa giá trị.

## Nạp Firmware ES3C28P trực tiếp trên Web & Mindmap Vận hành

- **`GET /flash`**: Giao diện nạp firmware trực tiếp từ trình duyệt Chrome / Edge (Web Serial + `esp-web-tools` tự phục vụ tại `/vendor/esp-web-tools/*`, không phụ thuộc CDN ngoài), có khóa xác nhận đúng bo **LCDWIKI/QDtech ES3C28P** (`ESP32-S3-N16R8`, 16MB QIO Flash + 8MB OPI PSRAM `qio_opi`), kiểm tra chữ ký USB VID:PID (`0x303A:0x1001`), đối chiếu SHA-256 trên trình duyệt và nạp cấu hình WiFi 2.4GHz + `DEVICE_TOKEN` qua Web Serial (`115200 baud`) không ghi `localStorage`/`sessionStorage`, tự che `[REDACTED]` trên serial log.
- **`GET /mindmap-es3c28p`**: Sơ đồ tư duy (mindmap) 5 nhánh hướng dẫn vận hành: (1) Dịch hội thoại 2 chiều, (2) Nạp Firmware ESP32-S3 16MB, (3) Provision WiFi/`DEVICE_TOKEN` qua Serial, (4) Test Mic–Loa–Màn hình–Cảm ứng, (5) Xử lý lỗi thực chiến.
- **`GET /api/firmware/es3c28p` & `GET /firmware/es3c28p/*`**: Trả metadata và 4 tệp nhị phân chuẩn ESP32-S3 16MB (`bootloader.bin` @ `0x0000`, `partitions.bin` @ `0x8000`, `boot_app0.bin` @ `0xE000`, `firmware.bin` @ `0x10000`, `manifest.json`, `SHA256SUMS`). Gateway kiểm định MD5 bảng phân vùng, header ESP32-S3 16MB và SHA-256 trước khi phục vụ file (lệch/hỏng trả `503`).
- Đóng gói lại sau khi build PlatformIO:

```bash
pio run -d firmware -e es3c28p
npm run package:es3c28p
```

## Ghi chú

- `gateway.js` và `index.html` ở thư mục gốc là bản legacy (cổng 8790, `GET /translate`, đọc `../web/index.html`), không được `package.json`/`render.yaml` dùng; nên xóa hoặc cách ly.
- `npm test` chạy test HTTP thật với server cục bộ trên cổng ngẫu nhiên (`127.0.0.1`) và mock upstream bằng `fetchImpl` trong tiến trình; không gọi mạng ngoài. Bộ test gồm `test/gateway.test.js` (dịch 5 ngôn ngữ, River/FreeModel/Google/Libre, auth/rate-limit/Content-Type), `test/device.test.js` (nhận diện UA/hints/MAC OUI), `test/provision.test.js` (WiFi QR/escape, `.mobileconfig`, SIM/eSIM, claim một lần/401/410, API và CLI), `test/langdetect.test.js` (nhận diện vi/en/ko/zh/ru, câu ngắn/mơ hồ, trộn ngôn ngữ, số/tên riêng), `test/conversation.test.js` (8 chiều hội thoại qua mock River, ngôn ngữ thứ ba, 422/hintLang, auth/429/415, `source="auto"`, UI tĩnh), `test/models.test.js` (khám phá `/models`, xếp hạng loại embedding/TTS, priority env thắng heuristic, `*_MODEL` cố định thắng tất cả, provider=auto, fallback model→model→provider khi 429/5xx/timeout, circuit-breaker, `/api/models` auth/không lộ key, `/api/models/refresh`), `test/quality.test.js` (context/glossary/tone/domain trong prompt, `quality=high` có lượt revise, giữ bản nháp khi revise lỗi, metadata model/quality/contextUsed, regression auth/429/415), `test/conversation-replay.test.js` (replay bong bóng, Auto chỉ gửi ASR final, chờ TTS, replay không đổi lượt, bỏ onend cũ) và `test/es3c28p-flash-mindmap.test.js` (kiểm định nhị phân ESP32-S3 16MB, SHA-256, routes `/flash` + `/mindmap-es3c28p`, Web Serial provisioning zero-leak).
- Kiểm tra riêng bằng `node --test test/conversation.test.js test/conversation-replay.test.js test/langdetect.test.js`. Property test sinh biến thể cho từng cặp. Test replay chạy script của trang với DOM, ASR và TTS mô phỏng.
