# Đối ứng ghép Anti + Devin — IoT mrbit-iot (giọng nói Deepgram + Edge TTS)

Ngày: 26/12/2026. Clone ghép: `~/workspace/iot-merged-voice`, nhánh `merged-voice`, từ main `d101e25`.
**Chưa push GitHub, chưa merge main, chưa deploy.** Chờ anh duyệt.

## Hai bản đầu vào

| Bản | Commit | Nhánh | Diff vs main `d101e25` | Test độc lập trước ghép |
|---|---|---|---|---|
| Anti (Antigravity Carbon) | `6f7304a` | `devin/1798182024-voice` (PR #1) | 35 file, +5576/−494 | 152/152 pass |
| Devin (Ultra) | `d4eb524` | `devin/1798193230-muse-voice` | 29 file, +2143/−168 | 167/167 pass |

22 file trùng nhau. Cả hai cùng dựa trên commit trung gian `0b43fbe` của PR #1.
Cách ghép: merge Anti làm lõi (sâu hơn về resilience/circuit/journal/firmware), merge Devin `--no-commit`,
resolve 13 file conflict theo Anti rồi graft thủ công điểm mạnh Devin vào; giữ test của cả hai, khử trùng ngữ nghĩa có ghi rõ bên dưới.

## Kết quả bản ghép

- Diff vs main `d101e25`: **42 file, +6508/−531**.
- `npm ci` exit 0; **`npm test`: 176/176 pass, 0 fail, 0 cancelled** (vòng đầu 156/176, sửa gốc qua 5 vòng tới 176/176).
- Firmware host tests (`bash firmware/test/run_host_tests.sh`, theo CI Devin): **7/7 OK** (board_es3c28p, fsm, pcm_proc, protocol, ptt, resilience, ws_frame).
- CI workflow của Devin giữ nguyên: `.github/workflows/voice.yml`, matrix Node 22/24, `npm ci` + `npm test` + host tests.
- `mp3-worker.js` + `journal-store.js` của Anti giữ nguyên.

## Bảng đối ứng 8 mục — lấy ý nào của ai

| # | Mục | Lấy của Anti | Lấy của Devin | Quyết định ghép / vì sao |
|---|---|---|---|---|
| 1 | Giao thức E2E firmware/gateway | Protocol builders/parser giàu, host-protocol C (`app_protocol`/`ws_proto`/`json_lite`), FSM, ES3C28P.md | `proto::VoiceTurn` state machine v6, `ws_frame`, `voice_peer`, audio HAL partial DMA, hello version 6, bắt buộc `turn_id`/`frame_count`, `stale_turn` | Cả hai: Anti làm lõi protocol, graft VoiceTurn v6 bên cạnh (không thay thế). Gateway ack version 6, client v6 thiếu/sai turn_id → `invalid_turn_id` (start) / `stale_turn` (stop/abort). Nới kiểm tra VoiceTurn: Anti cho ghi 55s=2750 frame, deadline xử lý 25s — Devin gốc conflates hai giới hạn này nên giới hạn nới `maxFrames > deadline/20 + 1500` mới invalid. `compatibleAudio` cắt object `audio_params` trước khi parse vì jsonGet của Anti chỉ đọc top-level. |
| 2 | try/catch, validate key | `validateApiKey` chặt (CR/LF/control/space/Unicode), sync Socket error → `connect_throw`, circuit-breaker ở speech | Key missing/blank/malformed → `asr_not_configured` attempts 0; key sai format đúng → `asr_failed` ngay khi stream chết, không chờ stop, connection khác không ảnh hưởng | Cả hai: validate của Anti + báo lỗi sớm của Devin (stream `reason()` và không có Groq fallback → `asr_failed` ngay ở frame đầu). |
| 3 | Transcript Metadata / fallback Groq / endpointing / im lặng | Metadata duration gate, thiếu Metadata/duration hụt → fallback Groq WAV cả lượt, empty Results/missing alternatives | `endpointing:'false'` + `interim_results:'false'` cho PTT, cổng im lặng AC-energy (DC offset không kích Groq), bad frame bỏ qua vẫn nhận primary nếu final+Metadata hợp lệ, final coverage + duration mismatch chặt | Cả hai. Siết Metadata: lệch duration > max(0,05s, 50%) hoặc final coverage < 90% expected → fallback. Tolerance 0,05s (không phải 0,03) vì turn 1 frame Metadata 0,06s là hợp lệ. Cổng im lặng chỉ gate đường Groq, không gate injected ASR. Fixture test Anti `Buffer.alloc(640,2)` là DC offset bị cổng im lặng chặn đúng → đổi sang sine AC biên độ 2000. |
| 4 | Deadline <30s / turnId / abort | Deadline mặc định 25s (biên dưới firmware 30s), turnId bỏ kết quả muộn, stale abort im lặng khi job đang chạy | `server/deadline.js` `stage()` race-release kể cả adapter bỏ qua signal, stage timeout env + mã lỗi riêng (`groq_timeout`/`translation_timeout`/`tts_timeout`), alias `WS_TURN_DEADLINE_MS`, pong kèm `turn_id`, stale abort báo `stale_turn` khi đang recording | Cả hai: giữ 25s của Anti (test Devin kỳ vọng 29000 sửa thành 25000, ghi chú trong test), graft stage() của Devin. Mã timeout ASR theo provider: groq → `groq_timeout`, còn lại `asr_timeout`. Stale abort: job chạy → im lặng (Anti), recording/idle → `stale_turn` (Devin). Usage ghi song song ASR (abort thấy signal ngay) nhưng lỗi ghi vẫn fail lượt `journal_unavailable`. |
| 5 | Deepgram KeepAlive / reconnect / circuit-breaker / backpressure | KeepAlive, reconnect replay, circuit-breaker có Retry-After (401/429), backpressure `bufferedAmount`, `openDeepgram` | `createDeepgram` factory: backoff 100ms→200ms, maxReconnects 2, breaker riêng, cutoff 128KB; replay **toàn bộ** recording và bỏ final cũ | Cả hai: lõi Anti + adapter `createDeepgram` của Devin bọc `openDeepgram` (backoff, breaker, invalid key → `deepgram_unavailable`). Replay giữ PCM cả lượt kể cả sau final, reset parts khi reconnect để không nhân đôi transcript. Production reconnect base 25ms (adapter test 100ms) để KeepAlive không bị lỡ. `DEEPGRAM_TIMEOUT_MS` cap finish budget. |
| 6 | Edge TTS retry / fallback / decoder worker / Node ≥22 | Retry 3 attempts, fallback OpenAI TTS, `mp3-worker` WASM decode không chặn event loop, cache theo voice | Node engines `22.x \|\| 24.x`, CI matrix 22/24, `edge_failed` retryable | Cả hai: giữ 3 attempts của Anti (test Devin "retries once"/attempts=2 sửa thành 3, ghi chú trong test — khử trùng ngữ nghĩa có chủ ý), engines + CI của Devin, thêm `edge_failed` vào retryable codes. |
| 7 | Đếm phút ASR / drain shutdown | `journal-store` rotation/archive, quota global/device, usage `.asr.jsonl`, drain graceful | Đếm đúng một lần mọi đường: abort/disconnect/shutdown/quota-reject/frame_count mismatch, row kèm `turnId`, `asrJournalFailures` trong health, storage failure hiện rõ | Cả hai: store/quota Anti + đếm-một-lần/turnId của Devin. `server.close` gọi `closeSession()` đếm recording đang dở trước khi destroy socket. Server turn id duy nhất xuyên session (turnSeq ở scope gateway) để rows shutdown phân biệt được. |
| 8 | Firmware xả ring buffer / WDT / giới hạn ghi âm + test lỗi thật | `drainAndFlushTurn`, WDT, host-protocol E2E, test resilience (hang/401/429/abort/kết quả muộn) | `Ring::peek/consume` cho DMA partial write, `pcm::sendFrames`, `test_pcm_proc`, `voice_peer` masked PTT E2E | Cả hai: drain/WDT Anti + peek/consume/sendFrames Devin. Test lỗi thật giữ của cả hai: 176 test gồm reconnect replay, bad frames, quota, shutdown, storage failure, stage timeout, firmware C++ masked PTT + host-protocol E2E qua TCP WebSocket thật. |

## Khử trùng test (ghi rõ, không nới test mù)

1. Ack `turn_timeout_ms`: 29000 (Devin) → 25000 (Anti, biên an toàn dưới firmware 30s).
2. Edge retry: attempts 2 (Devin) → 3 (Anti).
3. Fixture PCM DC offset → sine AC (cổng im lặng Devin chặn đúng DC).
4. Còn lại giữ nguyên test hai bản: 152 + 167 khử trùng còn 176 test chạy thật.

## Chưa kiểm chứng — không được coi là đã xong

- **Bo ES3C28P thật**: chưa nạp firmware, chưa đo mic/loa/ES8311/ampli, chưa provision token. Host tests + voice_peer chỉ chứng minh protocol trên máy tính, không chứng minh phần cứng.
- **DIN/DOUT GPIO6/GPIO8**: nguồn pinout mâu thuẫn, phải đo bo thật trước khi kết luận.
- **Deepgram key thật**: key `mrbit-iot` anh đã tạo nhưng chưa nạp Render env; chưa test ASR thật 5 ngôn ngữ, chưa đo độ trễ/chi phí thật. Gateway live vẫn `asrConfigured:false, ttsConfigured:false`.
- **Edge TTS thương mại**: endpoint không chính thức, chưa xác minh quyền thương mại/SLA Microsoft — chặn phát hành thương mại tới khi xác nhận hoặc thay Azure Speech/Piper self-host.
- PlatformIO build/nạp bo thật chưa làm trên bản ghép.
- Đo 20 câu/chiều yên tĩnh + ồn, số/phủ định, trần chi phí: chưa đo, chờ key thật + bo thật.

## Việc chờ anh duyệt

1. Duyệt bản ghép → push nhánh + merge main (hiện chưa push/merge/deploy).
2. Nạp Render env `ASR_PROVIDER=deepgram`, `DEEPGRAM_API_KEY` (anh tự dán), `TTS_PROVIDER=edge`, có thể `GROQ_API_KEY` fallback → deploy → kiểm `/healthz` asr/tts configured → test giọng nói thật 5 ngôn ngữ.
3. Xác nhận đã có bo ES3C28P trong tay chưa để nạp firmware + đo DIN/DOUT.
