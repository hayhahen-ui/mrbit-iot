// Host test cho PttDebouncer: chong nhieu nut, 1 lan nhan = 1 press event.
#include <cstdio>

#include "ptt.h"

static int gFail = 0;
#define CHECK(c)                                               \
  do {                                                         \
    if (!(c)) {                                                \
      std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); \
      ++gFail;                                                 \
    }                                                          \
  } while (0)

int main() {
  PttDebouncer d;
  d.debounceMs = 25;

  // Nhieu co (bounce) trong 10 ms: khong co event.
  d.update(true, 0);
  d.update(false, 3);
  d.update(true, 6);
  d.update(false, 9);
  d.update(true, 12);
  for (unsigned t = 13; t < 37; ++t) d.update(true, t);
  CHECK(!d.isPressed());
  CHECK(!d.consumePress());
  d.update(true, 37);  // 37 - 12 = 25 -> on dinh
  CHECK(d.isPressed());
  CHECK(d.consumePress());
  CHECK(!d.consumePress());  // chi 1 lan
  CHECK(!d.consumeRelease());

  // Giu lau: khong sinh them press event.
  for (unsigned t = 38; t < 1000; ++t) d.update(true, t);
  CHECK(d.isPressed());
  CHECK(!d.consumePress());
  CHECK(!d.consumeRelease());

  // Nha nut co nhieu.
  d.update(false, 1000);
  d.update(true, 1002);
  d.update(false, 1004);
  for (unsigned t = 1005; t < 1029; ++t) d.update(false, t);
  CHECK(d.isPressed());
  d.update(false, 1029);  // 1029 - 1004 = 25 -> on dinh nha
  CHECK(!d.isPressed());
  CHECK(d.consumeRelease());
  CHECK(!d.consumeRelease());
  CHECK(!d.consumePress());

  // Nha chua du debounce: van dang giu.
  PttDebouncer d2;
  d2.update(true, 0);
  d2.update(true, 25);
  CHECK(d2.isPressed() && d2.consumePress());
  d2.update(false, 100);
  d2.update(false, 120);  // 20 < 25
  CHECK(d2.isPressed());
  CHECK(!d2.consumeRelease());
  d2.update(false, 125);
  CHECK(!d2.isPressed());
  CHECK(d2.consumeRelease());

  if (gFail) {
    std::printf("test_ptt: %d failure(s)\n", gFail);
    return 1;
  }
  std::printf("test_ptt: OK\n");
  return 0;
}
