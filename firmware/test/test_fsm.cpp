// Host test cho Fsm: luong Idle -> Recording -> WaitingReply -> Playing -> Idle, timeout, Fault.
#include <cstdio>

#include "fsm.h"

static int gFail = 0;
#define CHECK(c)                                               \
  do {                                                         \
    if (!(c)) {                                                \
      std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); \
      ++gFail;                                                 \
    }                                                          \
  } while (0)

int main() {
  Fsm f;
  CHECK(f.state == State::Boot);
  CHECK(!f.recordTimedOut(1000, 15000));
  CHECK(!f.startRecord(Direction::ViToForeign, 0));  // chua Idle
  f.toIdle();
  CHECK(f.state == State::Idle);

  // Bat dau luot A.
  CHECK(f.startRecord(Direction::ViToForeign, 1000));
  CHECK(f.state == State::Recording);
  CHECK(f.dir == Direction::ViToForeign);
  CHECK(!f.startRecord(Direction::ForeignToVi, 1001));  // mot luot mot thoi diem
  CHECK(f.state == State::Recording);
  CHECK(f.dir == Direction::ViToForeign);
  CHECK(!f.recordTimedOut(16000, 15000));  // 15000: chua vuot
  CHECK(f.recordTimedOut(16001, 15000));   // vuot 1 ms
  CHECK(!f.waitTimedOut(999999, 100));     // khong ap dung ngoai WaitingReply

  // Nha nut -> WaitingReply.
  f.toWaiting(5000);
  CHECK(f.state == State::WaitingReply);
  CHECK(!f.waitTimedOut(35000, 30000));
  CHECK(f.waitTimedOut(35001, 30000));
  CHECK(!f.recordTimedOut(999999, 100));

  // Co result -> Playing.
  f.toPlaying(4000);
  CHECK(f.state == State::Playing);
  CHECK(!f.playTimedOut(63999, 60000));
  CHECK(f.playTimedOut(64001, 60000));
  CHECK(!f.startRecord(Direction::ForeignToVi, 5000));  // khong chen luot khi dang phat

  // Phat xong -> Idle, luot moi duoc phep.
  f.toIdle();
  CHECK(f.state == State::Idle);
  CHECK(f.startRecord(Direction::ForeignToVi, 70000));
  CHECK(f.state == State::Recording);
  CHECK(f.dir == Direction::ForeignToVi);
  CHECK(f.startedMs == 70000);

  // Fault: vao Fault, giu kFaultHoldMs, ve Idle.
  f.fault(71000);
  CHECK(f.state == State::Fault);
  CHECK(!f.faultHoldElapsed(72999, 2000));
  CHECK(f.faultHoldElapsed(73001, 2000));
  CHECK(!f.startRecord(Direction::ViToForeign, 73002));  // khong nhan luot khi Fault
  f.toIdle();
  CHECK(f.state == State::Idle);

  // Tren ESP32 unsigned long la 32-bit: kiem tra truong hop tran (chi co y nghia khi 32-bit).
  if (sizeof(unsigned long) == 4) {
    Fsm g;
    g.toIdle();
    CHECK(g.startRecord(Direction::ViToForeign, 0xFFFFFF00UL));
    CHECK(!g.recordTimedOut(0x00000100UL, 15000));
    CHECK(g.recordTimedOut(0x00001000UL, 15000));
  }

  if (gFail) {
    std::printf("test_fsm: %d failure(s)\n", gFail);
    return 1;
  }
  std::printf("test_fsm: OK\n");
  return 0;
}
