#pragma once
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace kaizen {

// 1) Dead-link detection: silent stream 12-15s closes half-open socket + 2x backoff up to 16x.
class DeadLinkDetector {
 public:
  explicit DeadLinkDetector(uint32_t baseTimeoutMs = 15000);
  void startStreaming(uint64_t nowMs);
  void stopStreaming();
  void onValidFrame(uint64_t nowMs);
  bool poll(uint64_t nowMs);
  bool isStreaming() const { return streaming_; }
  uint32_t streak() const { return streak_; }
  uint32_t currentThresholdMs() const;

 private:
  uint32_t baseTimeoutMs_;
  bool streaming_ = false;
  uint64_t lastValidMs_ = 0;
  uint32_t streak_ = 0;
};

// 2) Fatal vs retryable error classification + exponential backoff + jitter.
enum class ErrorClass { kRetryable, kFatal };

class RetryPolicy {
 public:
  static ErrorClass classifyHttp(int status);
  void onResult(int httpStatus, uint64_t nowMs, uint32_t jitterMs = 0);
  void reset();
  bool canRetry() const { return !stopped_; }
  bool stopped() const { return stopped_; }
  uint32_t fatalStreak() const { return fatalStreak_; }
  uint32_t retryAttempt() const { return retryAttempt_; }
  uint32_t nextDelayMs() const { return nextDelayMs_; }

 private:
  uint32_t fatalStreak_ = 0;
  uint32_t retryAttempt_ = 0;
  uint32_t nextDelayMs_ = 0;
  bool stopped_ = false;
};

// 3) Funnel telemetry: wifi_ok -> dns_ok -> tls_ok -> ws_upgrade -> hello_ack -> first_audio -> first_transcript -> first_tts
enum class FunnelStage : uint8_t {
  kWifiOk = 0,
  kDnsOk = 1,
  kTlsOk = 2,
  kWsUpgrade = 3,
  kHelloAck = 4,
  kFirstAudio = 5,
  kFirstTranscript = 6,
  kFirstTts = 7,
  kCount = 8
};

struct FunnelEvent {
  FunnelStage stage;
  uint64_t timestampMs;
};

class FunnelTelemetry {
 public:
  void reset();
  void record(FunnelStage stage, uint64_t timestampMs);
  bool hasStage(FunnelStage stage) const;
  const std::vector<FunnelEvent>& journal() const { return journal_; }

 private:
  bool seen_[static_cast<size_t>(FunnelStage::kCount)] = {false};
  std::vector<FunnelEvent> journal_;
};

// 5) Typestate fail-closed: only enter Streaming after auth + hello_ack.
enum class SessionState { kIdle, kAuthed, kStreaming, kFatal };

class SessionTypestate {
 public:
  void reset();
  void onAuthOk();
  void onHelloAck();
  bool enterStreaming();
  void onFatal();
  SessionState state() const { return state_; }
  bool canStream() const { return state_ == SessionState::kStreaming; }

 private:
  SessionState state_ = SessionState::kIdle;
  bool authOk_ = false;
  bool helloAck_ = false;
};

// 6) Reserve-before-use + validate-readback anti-rollback OTA A/B manager.
enum class Slot { kA, kB };

class OtaAbManager {
 public:
  explicit OtaAbManager(uint32_t initialVersion = 1, Slot initialSlot = Slot::kA);
  bool beginUpdate(uint32_t candidateVersion, const std::string& nonce);
  bool commitUpdate(bool readbackValid);
  void abortUpdate();
  Slot activeSlot() const { return activeSlot_; }
  uint32_t activeVersion() const { return activeVersion_; }
  bool hasReserved() const { return reserved_; }

 private:
  Slot activeSlot_;
  uint32_t activeVersion_;
  bool reserved_ = false;
  Slot stagedSlot_ = Slot::kB;
  uint32_t stagedVersion_ = 0;
  std::vector<std::string> usedNonces_;
};

// 7) Hard-capped audio/WS queue: drop with counter, flush cleanly on session change.
class BoundedQueue {
 public:
  explicit BoundedQueue(size_t capacity);
  bool push(std::vector<uint8_t> item);
  bool pop(std::vector<uint8_t>& out);
  void onSessionChange();
  size_t size() const { return items_.size(); }
  size_t capacity() const { return capacity_; }
  uint64_t droppedCount() const { return dropped_; }

 private:
  size_t capacity_;
  std::vector<std::vector<uint8_t>> items_;
  uint64_t dropped_ = 0;
};

}  // namespace kaizen
