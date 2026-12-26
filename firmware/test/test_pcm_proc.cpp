// Host test cho pcm_proc: chuyen mau 32-bit -> PCM16, ring SPSC, gom frame 20 ms.
#include <cstdint>
#include <cstdio>
#include <cstring>

#include "pcm_proc.h"

static int gFail = 0;
#define CHECK(c)                                                       \
  do {                                                                 \
    if (!(c)) {                                                        \
      std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c);         \
      ++gFail;                                                         \
    }                                                                  \
  } while (0)

int main() {
  // Format frame: 16 kHz mono PCM16, 20 ms = 320 mau = 640 byte.
  CHECK(pcm::kFrameSamples == 320);
  CHECK(pcm::kFrameBytes == 640);

  // INMP441: 24-bit valid nam o [31:8]; lay top 16 bit.
  CHECK(pcm::raw32ToPcm16(0x12345600u) == 0x1234);
  CHECK(pcm::raw32ToPcm16(0xFFFF0000u) == -1);
  CHECK(pcm::raw32ToPcm16(0x00000000u) == 0);
  CHECK(pcm::raw32ToPcm16(0x7FFF0000u) == 32767);
  CHECK(pcm::raw32ToPcm16(0x80000000u) == static_cast<int16_t>(-32768));
  // SPH0645: 18-bit valid o [31:14], LSB=0 -> lay top 16 bit van dung dau/do lon.
  CHECK(pcm::raw32ToPcm16(0xABCD0000u) == static_cast<int16_t>(0xABCD));

  // Ring: wrap-around, overflow bo phan du, doc dung thu tu.
  int16_t storage[8];
  pcm::Ring ring(storage, 8);
  CHECK(ring.capacity() == 8);
  CHECK(ring.empty());
  int16_t in[6] = {1, 2, 3, 4, 5, 6};
  CHECK(ring.write(in, 6) == 6);
  CHECK(ring.available() == 6);
  CHECK(ring.space() == 2);
  int16_t out[8] = {0};
  CHECK(ring.read(out, 4) == 4);
  CHECK(out[0] == 1 && out[3] == 4);
  CHECK(ring.available() == 2);
  // Ghi tiep 5 mau: con 6 cho trong (tail=4, head=6) -> ghi duoc 6 nhung chi co 5 dua vao.
  int16_t in2[5] = {7, 8, 9, 10, 11};
  CHECK(ring.write(in2, 5) == 5);
  CHECK(ring.available() == 7);
  CHECK(ring.write(in2, 5) == 1);  // day: chi nhan 1, bo 4
  CHECK(ring.available() == 8);
  CHECK(ring.space() == 0);
  CHECK(ring.read(out, 8) == 8);
  CHECK(out[0] == 5 && out[1] == 6 && out[2] == 7 && out[3] == 8 && out[6] == 11 && out[7] == 7);
  CHECK(ring.empty());
  CHECK(ring.read(out, 1) == 0);

  // Partial DMA write across ring wrap, then discard the tail on abort.
  CHECK(ring.write(in, 6) == 6);
  CHECK(ring.peek(out, 6) == 6);
  CHECK(ring.available() == 6 && out[0] == 1 && out[5] == 6);
  ring.consume(2);
  CHECK(ring.peek(out, 6) == 4 && out[0] == 3 && out[3] == 6);
  ring.consume(0);
  CHECK(ring.available() == 4);
  ring.reset();
  CHECK(ring.peek(out, 6) == 0);

  // Framer: 700 mau -> 2 frame (640) + 60 du; 260 mau nua -> 1 frame, con 0.
  int16_t big[700];
  for (int i = 0; i < 700; ++i) big[i] = static_cast<int16_t>(i);
  int16_t frames[4 * pcm::kFrameSamples];
  pcm::Framer framer;
  size_t got = framer.feed(big, 700, frames, 4);
  CHECK(got == 2);
  CHECK(framer.pending() == 60);
  for (int i = 0; i < 320; ++i) CHECK(frames[i] == i);
  for (int i = 0; i < 320; ++i) CHECK(frames[320 + i] == 320 + i);

  int16_t more[260];
  for (int i = 0; i < 260; ++i) more[i] = static_cast<int16_t>(700 + i);
  got = framer.feed(more, 260, frames, 4);
  CHECK(got == 1);
  CHECK(framer.pending() == 0);
  for (int i = 0; i < 60; ++i) CHECK(frames[i] == 640 + i);
  for (int i = 0; i < 260; ++i) CHECK(frames[60 + i] == 700 + i);

  // outFrames=0: khong mat mau, carry duoc giu cho lan sau.
  pcm::Framer f2;
  CHECK(f2.feed(big, 400, frames, 0) == 0);
  CHECK(f2.pending() == 320);
  CHECK(f2.feed(big + 400, 100, frames, 1) == 1);
  for (int i = 0; i < 320; ++i) CHECK(frames[i] == i);
  CHECK(f2.pending() == 100);

  // Feed tung mau le: bao toan tong so mau.
  pcm::Framer f3;
  int16_t seq = 0, single;
  size_t totalFrames = 0;
  const int N = 1000;
  for (int i = 0; i < N; ++i) {
    single = static_cast<int16_t>(i);
    totalFrames += f3.feed(&single, 1, frames, 4);
  }
  CHECK(totalFrames == static_cast<size_t>(N / 320));
  CHECK(f3.pending() == static_cast<size_t>(N % 320));
  (void)seq;

  if (gFail) {
    std::printf("test_pcm_proc: %d failure(s)\n", gFail);
    return 1;
  }
  std::printf("test_pcm_proc: OK\n");
  return 0;
}
