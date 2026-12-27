#pragma once
#include <cstdint>
#include <string>

namespace wsproto {
enum class Failure { Fatal, Retryable };

inline Failure upgradeFailure(int status) {
  if (status == 408 || status == 425 || status == 429 || (status >= 500 && status < 600))
    return Failure::Retryable;
  return Failure::Fatal;
}

struct Funnel {
  unsigned attempts = 0, tls = 0, upgraded = 0, hello = 0, ready = 0, stable = 0;
  unsigned fatal = 0, retryable = 0, dead = 0, rejected = 0;
};

class Link {
 public:
  bool idle() const { return state_ == State::Idle; }
  bool connected() const { return state_ == State::Open || state_ == State::Hello || ready(); }
  bool ready() const { return state_ == State::Ready; }
  bool begin() {
    if (!idle()) return false;
    state_ = State::Connecting;
    ++counts.attempts;
    return true;
  }
  bool tlsVerified() { return advance(State::Connecting, State::Tls, counts.tls); }
  bool upgraded() { return advance(State::Tls, State::Open, counts.upgraded); }
  bool sendHello() { return advance(State::Open, State::Hello, counts.hello); }
  bool acknowledge() { return advance(State::Hello, State::Ready, counts.ready); }
  void fail(Failure failure) {
    if (state_ == State::Blocked) return;
    if (failure == Failure::Fatal) {
      state_ = State::Blocked;
      ++counts.fatal;
    } else {
      state_ = State::Idle;
      ++counts.retryable;
    }
  }
  Funnel counts;

 private:
  enum class State { Idle, Connecting, Tls, Open, Hello, Ready, Blocked };
  State state_ = State::Idle;
  bool advance(State from, State to, unsigned& count) {
    if (state_ != from) {
      fail(Failure::Fatal);
      return false;
    }
    state_ = to;
    ++count;
    return true;
  }
};

template<size_t Capacity, size_t MaxBytes>
class TextQueue {
 public:
  bool push(std::string& text) {
    if (count_ == Capacity || text.size() > MaxBytes - bytes_) return false;
    bytes_ += text.size();
    entries_[(head_ + count_) % Capacity].swap(text);
    ++count_;
    return true;
  }
  bool pop(std::string& out) {
    if (!count_) return false;
    bytes_ -= entries_[head_].size();
    out.swap(entries_[head_]);
    std::string().swap(entries_[head_]);
    head_ = (head_ + 1) % Capacity;
    --count_;
    return true;
  }
  void clear() {
    std::string discard;
    while (pop(discard)) {}
  }

 private:
  std::string entries_[Capacity];
  size_t head_ = 0, count_ = 0, bytes_ = 0;
};
}
