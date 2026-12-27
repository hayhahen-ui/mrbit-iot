#include "kaizen_p0.h"

#include <algorithm>

namespace kaizen {

DeadLinkDetector::DeadLinkDetector(uint32_t baseTimeoutMs)
    : baseTimeoutMs_(std::max<uint32_t>(12000, std::min<uint32_t>(15000, baseTimeoutMs))) {}

void DeadLinkDetector::startStreaming(uint64_t nowMs) {
  streaming_ = true;
  lastValidMs_ = nowMs;
}

void DeadLinkDetector::stopStreaming() {
  streaming_ = false;
}

void DeadLinkDetector::onValidFrame(uint64_t nowMs) {
  lastValidMs_ = nowMs;
  streak_ = 0;
}

uint32_t DeadLinkDetector::currentThresholdMs() const {
  const uint32_t mult = 1u << std::min<uint32_t>(streak_, 4u);  // 1x, 2x, 4x, 8x, 16x
  return baseTimeoutMs_ * mult;
}

bool DeadLinkDetector::poll(uint64_t nowMs) {
  if (!streaming_) return false;
  if (nowMs < lastValidMs_) return false;
  if (nowMs - lastValidMs_ >= currentThresholdMs()) {
    if (streak_ < 4) ++streak_;
    lastValidMs_ = nowMs;
    return true;
  }
  return false;
}

ErrorClass RetryPolicy::classifyHttp(int status) {
  if (status == 401 || status == 403) return ErrorClass::kFatal;
  return ErrorClass::kRetryable;
}

void RetryPolicy::onResult(int httpStatus, uint64_t /*nowMs*/, uint32_t jitterMs) {
  if (stopped_) return;
  if (classifyHttp(httpStatus) == ErrorClass::kFatal) {
    ++fatalStreak_;
    if (fatalStreak_ >= 3) {
      stopped_ = true;
      nextDelayMs_ = 0;
    }
    return;
  }
  fatalStreak_ = 0;
  const uint32_t shift = std::min<uint32_t>(retryAttempt_, 5u);
  nextDelayMs_ = 1000u * (1u << shift) + std::min<uint32_t>(jitterMs, 1000u);
  ++retryAttempt_;
}

void RetryPolicy::reset() {
  fatalStreak_ = 0;
  retryAttempt_ = 0;
  nextDelayMs_ = 0;
  stopped_ = false;
}

void FunnelTelemetry::reset() {
  for (size_t i = 0; i < static_cast<size_t>(FunnelStage::kCount); ++i) seen_[i] = false;
  journal_.clear();
}

void FunnelTelemetry::record(FunnelStage stage, uint64_t timestampMs) {
  const size_t idx = static_cast<size_t>(stage);
  if (idx >= static_cast<size_t>(FunnelStage::kCount)) return;
  seen_[idx] = true;
  journal_.push_back({stage, timestampMs});
}

bool FunnelTelemetry::hasStage(FunnelStage stage) const {
  const size_t idx = static_cast<size_t>(stage);
  if (idx >= static_cast<size_t>(FunnelStage::kCount)) return false;
  return seen_[idx];
}

void SessionTypestate::reset() {
  state_ = SessionState::kIdle;
  authOk_ = false;
  helloAck_ = false;
}

void SessionTypestate::onAuthOk() {
  if (state_ == SessionState::kFatal) return;
  authOk_ = true;
  state_ = SessionState::kAuthed;
}

void SessionTypestate::onHelloAck() {
  if (state_ == SessionState::kFatal) return;
  helloAck_ = true;
}

bool SessionTypestate::enterStreaming() {
  if (state_ == SessionState::kFatal) return false;
  if (!authOk_ || !helloAck_) return false;
  state_ = SessionState::kStreaming;
  return true;
}

void SessionTypestate::onFatal() {
  state_ = SessionState::kFatal;
}

OtaAbManager::OtaAbManager(uint32_t initialVersion, Slot initialSlot)
    : activeSlot_(initialSlot), activeVersion_(initialVersion) {}

bool OtaAbManager::beginUpdate(uint32_t candidateVersion, const std::string& nonce) {
  if (reserved_ || nonce.empty()) return false;
  if (candidateVersion <= activeVersion_) return false;  // anti-rollback
  for (const auto& n : usedNonces_) {
    if (n == nonce) return false;  // idempotency / replay protection
  }
  usedNonces_.push_back(nonce);
  stagedSlot_ = (activeSlot_ == Slot::kA) ? Slot::kB : Slot::kA;
  stagedVersion_ = candidateVersion;
  reserved_ = true;
  return true;
}

bool OtaAbManager::commitUpdate(bool readbackValid) {
  if (!reserved_) return false;
  reserved_ = false;
  if (!readbackValid) return false;
  activeSlot_ = stagedSlot_;
  activeVersion_ = stagedVersion_;
  return true;
}

void OtaAbManager::abortUpdate() {
  reserved_ = false;
  stagedVersion_ = 0;
}

BoundedQueue::BoundedQueue(size_t capacity) : capacity_(std::max<size_t>(1, capacity)) {}

bool BoundedQueue::push(std::vector<uint8_t> item) {
  if (items_.size() >= capacity_) {
    ++dropped_;
    return false;
  }
  items_.push_back(std::move(item));
  return true;
}

bool BoundedQueue::pop(std::vector<uint8_t>& out) {
  if (items_.empty()) return false;
  out = std::move(items_.front());
  items_.erase(items_.begin());
  return true;
}

void BoundedQueue::onSessionChange() {
  items_.clear();
}

}  // namespace kaizen
