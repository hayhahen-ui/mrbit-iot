#pragma once
#include <array>
#include <cstddef>
#include <cstdint>
#include <utility>

namespace kaizen {
enum class Failure { Retryable, Fatal };
constexpr Failure upgradeFailure(unsigned status) {
  return (status == 0 || status == 408 || status == 425 || status == 429 ||
          (status >= 500 && status <= 599)) ? Failure::Retryable : Failure::Fatal;
}
constexpr unsigned long jitter(unsigned long cap, uint32_t entropy) {
  const auto width = cap / 4;
  return cap - (entropy % (width + 1));
}

template<class T, size_t Capacity> class RejectQueue {
 public:
  bool push(T&& value) {
    if (count_ == Capacity) return false;
    entries_[(head_ + count_) % Capacity] = std::move(value);
    ++count_;
    return true;
  }
  bool pop(T& value) {
    if (!count_) return false;
    value = std::move(entries_[head_]);
    entries_[head_] = T{};
    head_ = (head_ + 1) % Capacity;
    --count_;
    return true;
  }
  void clear() { while (count_) { T unused; pop(unused); } }
 private:
  static_assert(Capacity > 0, "queue requires positive capacity");
  std::array<T, Capacity> entries_{};
  size_t head_ = 0, count_ = 0;
};

// Only a matched translation for this turn unlocks the amplifier, and only once.
class PlaybackGate {
 public:
  void reset() { phase_ = Phase::Locked; }
  void confirmTranslation(bool currentWaitingTurn, bool matched) {
    if (phase_ != Phase::Playing) phase_ = currentWaitingTurn && matched ? Phase::Ready : Phase::Locked;
  }
  bool start(bool currentWaitingTurn, bool validAudio) {
    if (phase_ != Phase::Ready || !currentWaitingTurn || !validAudio) return false;
    phase_ = Phase::Playing;
    return true;
  }
 private:
  enum class Phase { Locked, Ready, Playing };
  Phase phase_ = Phase::Locked;
};

// Store must supply a trusted monotonic floor, exclusively owned by the updater.
// No default-on-read-error or rollback of a reservation after a failed commit.
template<class Store> bool reserveAndReadBack(Store& store, uint32_t running, uint32_t candidate) {
  uint32_t floor = 0;
  if (!running || !store.read(floor) || !floor || candidate <= running || candidate <= floor) return false;
  if (!store.reserve(candidate)) return false;
  uint32_t observed = 0;
  return store.read(observed) && observed == candidate;
}
}  // namespace kaizen
