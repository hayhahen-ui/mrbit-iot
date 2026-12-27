#include <cassert>
#include <cstdio>
#include <cstring>
#include "pcm_proc.h"
#include "stream_guard.h"
#include "ws_frame.h"

int main() {
  constexpr size_t bytes = pcm::kFrameBytes;
  uint8_t wire[4 + bytes] = {0x82, 126, 2, 128};
  for (size_t i = 4; i < sizeof wire; ++i) wire[i] = static_cast<uint8_t>(i);
  wsproto::IncomingPcm<bytes> pcm;
  assert(!pcm.begin(bytes - 1) && !pcm.begin(bytes + 1));
  for (size_t cut = 1; cut < sizeof wire; ++cut) {
    wsframe::ServerFrameParser parser;
    size_t offset = 0;
    auto receive = [&](size_t end) {
      if (!parser.headerReady()) {
        offset += parser.feed(wire + offset, end - offset);
        if (!parser.headerReady()) return;
        assert(parser.opcode() == wsframe::kBinary && pcm.begin(parser.payloadRemaining()));
      }
      pcm.append(wire + offset, end - offset);
      parser.consumePayload(end - offset);
      offset = end;
    };
    receive(cut);
    assert(!pcm.take());
    receive(sizeof wire);
    const auto* frame = pcm.take();
    assert(frame && !parser.payloadRemaining() && !std::memcmp(frame, wire + 4, bytes));
    assert(!pcm.take());
    if (cut > 4) {
      assert(pcm.begin(bytes));
      pcm.append(wire + 4, cut - 4);
      pcm.discard();
      pcm.append(wire + cut, sizeof wire - cut);
      assert(!pcm.take());
    }
  }
  std::printf("PCM over TLS: %zu/%zu cuts OK\n", sizeof wire - 1, sizeof wire - 1);
}
