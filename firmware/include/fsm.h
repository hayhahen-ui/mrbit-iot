#pragma once
// FSM luot thoai (host-testable): Idle -> Recording -> WaitingReply -> Playing -> Idle;
// loi/mat mang/timeout -> Fault (im lang), ve Idle sau kFaultHoldMs. Khong tu phat lai luot cu.
enum class State { Boot, Idle, Recording, WaitingReply, Playing, Fault };
enum class Direction { ViToForeign, ForeignToVi };

struct Fsm {
  State state = State::Boot;
  Direction dir = Direction::ViToForeign;
  unsigned long startedMs = 0;

  void toIdle() { state = State::Idle; }

  bool startRecord(Direction d, unsigned long now) {
    if (state != State::Idle) return false;  // mot luot mot thoi diem
    dir = d;
    startedMs = now;
    state = State::Recording;
    return true;
  }
  bool recordTimedOut(unsigned long now, unsigned long maxMs) const {
    return state == State::Recording && (now - startedMs > maxMs);
  }
  void toWaiting(unsigned long now) {
    state = State::WaitingReply;
    startedMs = now;
  }
  bool waitTimedOut(unsigned long now, unsigned long maxMs) const {
    return state == State::WaitingReply && (now - startedMs > maxMs);
  }
  void toPlaying(unsigned long now) {
    state = State::Playing;
    startedMs = now;
  }
  bool playTimedOut(unsigned long now, unsigned long maxMs) const {
    return state == State::Playing && (now - startedMs > maxMs);
  }
  void fault(unsigned long now) {
    state = State::Fault;
    startedMs = now;
  }
  bool faultHoldElapsed(unsigned long now, unsigned long holdMs) const {
    return state == State::Fault && (now - startedMs > holdMs);
  }
};
