# Audit độc lập Toán lớp 3 · mrbit-iot · 34c5db6

## Xác nhận phạm vi

- Repo đối chiếu là `https://github.com/hayhahen-ui/mrbit-iot`.
- HEAD kiểm tra là `34c5db6e4244c79b658fb98ce323a0cb6aba282a`.
- Mục tiêu là lộ trình `/hoc-tap` cho Toán lớp 3, 81 bài, 16 chủ đề, nội dung tự biên soạn.
- Nhãn cách ly giữ nguyên `rights_status=unverified`, `publishable=false`, `pilot=false` tại `web/learning-data-math3.js:6-10` và `web/learning.html:23,100`.
- Live được kiểm tra bằng `curl` lúc audit. `/hoc-tap` trả HTTP 200, có 81 bài và hai nhãn cách ly. Live chưa có `/learning-progress-math3.js` và trả HTTP 404. Live đang chạy bộ script hiện hữu gồm `learning-data-math3.js`, `learning-solver-math3.js`, `voice-intent.js`, `voice-intent-math3.js`, `learning.js`, `learning-voice.js`. Patch phiên này chưa deploy.

## Discovery từ code

| Lớp | Bằng chứng | Kết luận |
|---|---|---|
| Catalog | `web/learning-data-math3.js:22-205` | 16 topic, lesson 1–81, split Tập 1 1–44 và Tập 2 45–81, mỗi lesson có objective/example/practiceTypes. |
| Catalog gate | `web/learning-data-math3.js:246-292` | Kiểm tra đủ bài, range, book, isolation và difficulty band. `auditCurriculum()` kiểm tra 7 skill area đã khai báo. Đây là gate trong repo, chưa phải xác nhận pháp lý với CTGDPT/SGK. |
| Generator | `web/learning-solver-math3.js:343-431,742-830` | RNG xác định theo seed. Basic/advanced dùng practiceTypes của lesson. Gifted sinh pattern, reverse geometry và place reasoning. |
| Chấm | `web/learning-solver-math3.js:863-948` | `gradeAnswer()` giữ API cũ. `gradeWithPolicy()` giới hạn hai lần thử, chỉ award đúng lần đầu, không trả expected ở lần sai đầu. |
| Hints | `web/learning-solver-math3.js:349-370,951-973` | Mỗi câu có 3 hint theo type. Fuzz gate chặn hint chứa answerDisplay. |
| Progress | `web/learning-progress-math3.js:1-219` | State chỉ trong RAM phiên. Có record attempt, due review, assessment scope lesson/topic/all/review, report, export/import JSON bounded. Không lưu tên, audio hoặc free-text answer. |
| UI | `web/learning.html:117-186`, `web/learning.js:245-502` | Chọn mode, test chủ đề/tổng hợp, ôn câu đến hạn, hint, retry policy, progress report, import/export. |
| Mic/PTT | `web/learning-voice.js:13,223-300,329-374,469-517,520-840` | PTT tối đa 12 giây, AbortSignal timeout 25 giây, stop track, zero PCM cleanup. Đây là browser→gateway path. Chưa phải firmware E2E. |
| Static serving | `server/gateway.js:102-118` | Module progress đã có route local. |

## Invariant và phản ví dụ

| Invariant | Phản ví dụ đã kiểm | Kết quả |
|---|---|---|
| 81 lesson và 16 topic, range liên tục | Xóa/đổi một lesson trong catalog | `validateCatalog()` và content oracle fail. |
| Example không drift | Đổi answer của từng lesson | Oracle 81 answer tại `test/learning-content-audit.test.js:9-32` fail theo lesson. |
| Choice phải unique và có đáp án đúng | Seed 0, 1, 7, 42, 999, 20261228, `0xffffffff`, mọi lesson/mode | `auditGenerators()` không có lỗi. |
| Hint không lộ đáp án | Hint xác suất từng chứa “có thể/không thể” | Đã đổi wording trung tính, fuzz không còn `answer_in_hint`. |
| Câu sai lần đầu không lộ đáp án | Submit choice sai lần 1 | `gradeWithPolicy()` trả `terminal=false`, không có `expected`; UI khóa choice và yêu cầu gõ lần hai. |
| Đúng sau khi đoán không được điểm first-try | Sai lần 1, đúng lần 2 | `awarded=0`, progress ghi `firstTryCorrect=false`. |
| Câu đến hạn ôn phải xuất hiện | `dueAt=now+10 phút` sau sai | `getDueReviews()` xuất hiện đúng sau cửa sổ 10 phút. |
| Report không chứa dữ liệu nhận dạng | State chứa nhiều attempt | Report chỉ có aggregate, isolation và privacy flags. |
| Mic tắt phải xóa PCM | Cancel, HTTP error, timeout | `stopMic()` fill PCM và `finally` fill raw/resampled PCM. |
| Live không được coi là patch local | `curl /learning-progress-math3.js` live | HTTP 404. Chưa có tuyên bố live đã nhận patch. |

## P0/P1

| ID | Mức | Phát hiện | File:dòng và bằng chứng | Trạng thái |
|---|---|---|---|---|
| P0-HW-001 | P0 mở | Chưa có bằng chứng bo ESP32-S3 thật chạy đủ firmware→WSS→ASR→dịch→TTS→loa. Host test dùng adapter/mock. | `firmware/src/main.cpp:30-35` là mô tả chain; `README.md:62` ghi test dùng ASR giả lập/ring host. | Chưa đóng. Cần checklist nạp bo và log/trace thật. |
| P0-PILOT-001 | P0 mở | Pilot trẻ chưa đủ quyền/privacy/đồng ý phụ huynh. | `web/learning.html:23,100`; `web/learning-data-math3.js:6-10`. | Giữ cách ly. Không mở pilot. |
| P1-LIVE-001 | P1 | Live chưa chứa patch assessment/progress. | Live `/hoc-tap` HTTP 200, live `/learning-progress-math3.js` HTTP 404; local route `server/gateway.js:102-118`. | Đúng quyết định không deploy. |
| P1-STANDARD-001 | P1 | Repo có skill-area declaration nhưng không có ma trận điều khoản CTGDPT/ấn bản SGK và người duyệt. | `web/learning-data-math3.js:12-20,208-274`. | Gate chỉ chứng minh cấu trúc nội bộ. Devin cần đối chiếu chuẩn ngoài repo trước publish. |
| P1-EXAMPLE-001 | P1 | Text example không tự sinh proof từ AST. Oracle 81 answer và các phép tính rủi ro cao đã có, phần diễn giải vẫn cần người duyệt sư phạm. | `web/learning-data-math3.js:48-166`; `test/learning-content-audit.test.js:9-60`. | Đã giảm drift, chưa thay review nội dung người thật. |
| P1-PERSIST-001 | P1 | Tiến độ mất khi reload nếu người lớn không export JSON. | `web/learning-progress-math3.js:1-4,187-214`. | Chủ ý privacy. Cần quyết định lưu bền sau khi có consent/policy. |
| P1-MIC-001 | P1 | Mic/PTT, timeout và zeroization có test harness, chưa có browser hardware test và chưa có consent gate riêng cho trẻ. | `web/learning-voice.js:223-300,346-374,469-517`; `test/learning-progress-math3.test.js` chỉ dùng DOM mock. | Chưa đóng. |
| P1-GUESS-001 | P1 | Anti-guess giảm đoán bằng first-try score, không tính điểm nếu đã xin hint, khóa choice sau miss và bắt gõ lần hai. Không thể chứng minh trẻ đã tự tính nếu không quan sát. | `web/learning-solver-math3.js:911-948`; `web/learning.js:288-297`. | Đã đóng phần code, còn giới hạn đo lường. |


## Phản ví dụ bổ sung sau vòng review trước

- `buildAssessment(scope=all,count=15)` trước đây chỉ lấy các lesson đầu và không giữ ID duy nhất. Reproducer local trả topic `{1,2}` và lặp `q-bN-1`. Đã sửa tại `web/learning-progress-math3.js:120-136` bằng phân phối đều, `questionIndex` và dedupe review.
- HSG assessment trước đây gọi generator với index `0` mỗi lần nên toàn bộ câu là `subtype=pattern`. Đã truyền index ổn định qua `web/learning-progress-math3.js:133` và `web/learning-solver-math3.js:810-819`.
- Bài 5, 18, 74 có tỷ lệ prompt trùng khi fuzz 100 seed. Đã mở rộng pool hình học/khối/xác suất và reroll prompt trùng tại `web/learning-solver-math3.js:528-547,728-740,813-827`. Fuzz hiện 0/100 duplicate cho các lesson này.
- Practice type `right_angle`, `compose_4d/5d`, `order_10000/100000`, `polygon_perimeter`, `grid_area`, `stock_change`, `calendar_shift`, `classify_data` từng rơi vào fallback. Đã thêm branch sinh câu và test `every declared practice type reaches its own generator branch` trong `test/learning-progress-math3.test.js`.

## Patch áp dụng

- `web/learning-data-math3.js` thêm `CURRICULUM_AREAS`, `difficultyBand`, `auditCurriculum()`.
- `web/learning-solver-math3.js` thêm mode metadata, HSG generator, hints, anti-guess policy, prompt de-duplication và generator audit. Các practice type bổ sung có generator riêng, không rơi vào safe fallback.
- `web/learning-progress-math3.js` là module mới cho state RAM, assessment scope, spaced review, report, JSON import/export. Assessment tổng hợp dàn đều lesson, ID câu duy nhất, HSG đổi ba họ suy luận.
- `web/learning.html`, `web/learning.js`, `web/learning.css` thêm controls và luồng UI.
- `web/learning.html:28` đổi liên kết Lớp 3 từ preview Bài 5 sang catalog 81 bài. Preview Bài 5 vẫn giữ như bài mẫu cũ.
- `server/gateway.js` serve module progress.
- `test/learning-content-audit.test.js`, `test/learning-progress-math3.test.js` thêm oracle 81 ví dụ, fuzz, policy, progress, DOM/privacy contract.
- Các sửa firmware/journal từ audit trước vẫn đang uncommitted trong worktree. Không merge, không deploy.

## Test thật

| Lệnh | Kết quả |
|---|---|
| `npm test` | 358 pass, 0 fail. |
| `node --test test/learning-math3.test.js test/learning-progress-math3.test.js test/learning-content-audit.test.js` | 17 pass, 0 fail. |
| `node --test test/learning-content-audit.test.js` | 2 pass, 0 fail. |
| `git diff --check` | pass. |
| `node -c web/learning-progress-math3.js`, `node -c web/learning-solver-math3.js`, `node -c web/learning.js` | pass từng file. |
| `python3 -m pytest -q` | 271 passed, 1 warning `CallSpec2` deprecation. |
| `bash firmware/test/run_host_tests.sh` | `HOST TESTS OK`, gồm test_board_es3c28p, PCM TLS 643/643 cuts, FSM, protocol, OTA policy, resilience, WS frame. Không phải bằng chứng bo thật. |
| `npm audit --omit=dev --audit-level=high` | `found 0 vulnerabilities`. |
| Playwright headless Chromium | Chưa chạy được. `/usr/bin/chromium` tồn tại nhưng wrapper trỏ tới `/usr/lib/chromium/chromium` không có trong runtime. DOM integration mock đã chạy. |
| `curl https://mrbit-iot.onrender.com/hoc-tap` | HTTP 200, 7,777 bytes ở lần kiểm tra này. |
| `curl https://mrbit-iot.onrender.com/learning-progress-math3.js` | HTTP 404. Live chưa nhận patch. |

## Vòng review

### Vòng 1

- Kiểm tra schema catalog, answer oracle, difficulty order, choice uniqueness, correct-choice reachability, deterministic seed, empty/malformed progress, two-attempt policy, due review, report privacy, DOM mounting và no browser storage.
- Fuzz 81 × 3 mode × 7 seed × 5 câu.
- Phản ví dụ tìm được là answer leak trong hint xác suất. Đã sửa.

### Vòng 2

- Chạy lại full npm suite và learning-specific suite.
- Ép wrong choice qua DOM mock. Tất cả choice bị khóa sau miss đầu, answer chưa lộ, hint hiển thị, focus chuyển về typed input.
- Fuzz prompt duplicate và ép từng practice type. Đóng các lỗi phân phối đề, ID câu trùng, HSG lặp một subtype và practice type rơi vào fallback.
- Kiểm tra live độc lập. Live vẫn baseline 404 cho module mới, không gán trạng thái local cho live.
- Không còn P0/P1 mới do patch local. P0 phần bo thật, consent pilot và P1 chuẩn ngoài repo vẫn mở.

## Checklist pilot và E2E bo thật

1. Giữ `rights_status=unverified`, `publishable=false`, `pilot=false` trong catalog và `/hoc-tap`.
2. Có văn bản duyệt CTGDPT/ấn bản SGK, rà từng 81 example, đáp án, đơn vị, hình minh họa, giọng Mr.Bit.
3. Cài consent phụ huynh, thu hồi consent, xóa dữ liệu, phân quyền phụ huynh/giáo viên, retention và incident path. Chưa bật trước khi test.
4. Build firmware ESP32-S3 ES3C28P từ clean clone, ghi lại compiler/toolchain, board ID và artifact digest.
5. Nạp CA, device ID/token riêng. Xác nhận bo không có API key AI, không dùng `setInsecure`, không dùng GPIO 35/36/37 cho N16R8.
6. Chạy WSS public với TLS proxy, hello v6, `listen.start`, PCM16 16 kHz mono 20 ms, `listen.stop`, kiểm tra response order `stt → translation → tts` và phát loa.
7. Đo timeout từng chặng, Render cold start, mất Wi-Fi, reconnect/backoff, duplicate `requestId/turn_id`, câu lặp thật, audio backpressure và late response.
8. Tắt mạng giữa upload, giữa ASR, giữa dịch và giữa TTS. Xác nhận không có lượt kép, không tính điểm kép, mic/PCM được giải phóng.
9. Kiểm tra OTA trên chip thật với signature P-256, version floor, rollback slot, power loss giữa ghi, image hỏng, downgrade và boot failure. OTA code hiện có verify key/signature tại `firmware/src/ota.cpp:14-41`, floor tại `44-53`, download/hash tại `55-116`; cần test nguồn điện và bootloader thật.
10. Chỉ khi evidence liên tục cùng manifest/app, consent và review nội dung đạt, mới xem xét thay nhãn pilot.

## Anti tích hợp

- Tích hợp `test/learning-progress-math3.test.js` và `test/learning-content-audit.test.js` vào gate đối ứng.
- Soi live 404/module mismatch, score first-try, hint answer leak, review seed, report không chứa identity/audio/free-text, và isolation flags.
- Không coi `npm test` hoặc host firmware test là E2E bo thật.

## Devin nên soi

- Review 81 answer oracle với phép tính độc lập và chuẩn CTGDPT/SGK được phép dùng.
- Kiểm tra pedagogical progression của basic→advanced→gifted, đặc biệt HSG reverse geometry/pattern/place reasoning có phù hợp lứa tuổi và topic không.
- Kiểm tra policy consent, retention, quyền phụ huynh/giáo viên, import JSON và threat model XSS/clipboard khi người lớn xuất báo cáo.
- Chạy browser thật trên Chrome/Android/iOS với mic permission, PTT down/up/cancel, visibility change, timeout, offline, screen reader và focus.
- Chạy bo ES3C28P thật, network fault injection, WSS public, OTA signed image/rollback/anti-downgrade, journal persistent disk sau restart.
