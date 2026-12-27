// Host test cho ws_frame: SHA1/base64/acceptKey, encode client frame, parser server frame.
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "ws_frame.h"

static int gFail = 0;
#define CHECK(c)                                               \
  do {                                                         \
    if (!(c)) {                                                \
      std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); \
      ++gFail;                                                 \
    }                                                          \
  } while (0)

static std::string hex(const uint8_t* p, size_t n) {
  static const char* d = "0123456789abcdef";
  std::string s;
  for (size_t i = 0; i < n; ++i) {
    s.push_back(d[p[i] >> 4]);
    s.push_back(d[p[i] & 0xF]);
  }
  return s;
}

static std::string hexStr(const std::string& s) {
  return hex(reinterpret_cast<const uint8_t*>(s.data()), s.size());
}

int main() {
  // SHA1 test vector FIPS 180-1 / RFC 3174.
  uint8_t d[20];
  wsframe::sha1(reinterpret_cast<const uint8_t*>("abc"), 3, d);
  CHECK(hex(d, 20) == "a9993e364706816aba3e25717850c26c9cd0d89d");
  wsframe::sha1(nullptr, 0, d);
  CHECK(hex(d, 20) == "da39a3ee5e6b4b0d3255bfef95601890afd80709");
  // Message 56 byte (bien padding 2 block).
  const char* m56 = "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq";
  wsframe::sha1(reinterpret_cast<const uint8_t*>(m56), std::strlen(m56), d);
  CHECK(hex(d, 20) == "84983e441c3bd26ebaae4aa1f95129e5e54670f1");

  // Base64 vectors RFC 4648.
  CHECK(wsframe::base64Encode(reinterpret_cast<const uint8_t*>(""), 0) == "");
  CHECK(wsframe::base64Encode(reinterpret_cast<const uint8_t*>("f"), 1) == "Zg==");
  CHECK(wsframe::base64Encode(reinterpret_cast<const uint8_t*>("fo"), 2) == "Zm8=");
  CHECK(wsframe::base64Encode(reinterpret_cast<const uint8_t*>("foo"), 3) == "Zm9v");
  CHECK(wsframe::base64Encode(reinterpret_cast<const uint8_t*>("foobar"), 6) == "Zm9vYmFy");

  // RFC6455 4.2.2 example.
  CHECK(wsframe::acceptKey("dGhlIHNhbXBsZSBub25jZQ==") == "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");

  // RFC6455 5.7: client masked "Hello" = 81 85 37 fa 21 3d 7f 9f 4d 51 58.
  {
    const std::string f =
        wsframe::encodeClientFrame(wsframe::kText, reinterpret_cast<const uint8_t*>("Hello"), 5, 0x37fa213d);
    CHECK(hexStr(f) == "818537fa213d7f9f4d5158");
  }
  // Unmasked payload check (own decoder) cho len 125/126/65535/65536.
  {
    std::vector<uint8_t> p(65536 + 10);
    for (size_t i = 0; i < p.size(); ++i) p[i] = static_cast<uint8_t>(i * 7 + 3);
    const size_t lens[4] = {125, 126, 65535, 65536};
    for (size_t li = 0; li < 4; ++li) {
      const size_t n = lens[li];
      const std::string f = wsframe::encodeClientFrame(wsframe::kBinary, p.data(), n, 0x01020304);
      const uint8_t* u = reinterpret_cast<const uint8_t*>(f.data());
      CHECK((u[0] & 0x80) == 0x80);
      CHECK((u[0] & 0x0F) == wsframe::kBinary);
      CHECK((u[1] & 0x80) == 0x80);  // MASK=1
      size_t off = 2;
      size_t len = u[1] & 0x7F;
      if (len == 126) {
        len = (static_cast<size_t>(u[2]) << 8) | u[3];
        off = 4;
      } else if (len == 127) {
        len = 0;
        for (int i = 2; i < 10; ++i) len = (len << 8) | u[i];
        off = 10;
      }
      CHECK(len == n);
      const uint8_t mk[4] = {0x01, 0x02, 0x03, 0x04};
      CHECK(std::memcmp(u + off, mk, 4) == 0);
      off += 4;
      CHECK(f.size() == off + n);
      bool ok = true;
      for (size_t i = 0; i < n; i += 97) {
        if (u[off + i] != static_cast<uint8_t>(p[i] ^ mk[i % 4])) ok = false;
      }
      CHECK(ok);
    }
  }

  // Parser: text "Hello" unmasked 81 05 48 65 6c 6c 6f.
  {
    wsframe::ServerFrameParser pr;
    const uint8_t frame[] = {0x81, 0x05, 'H', 'e', 'l', 'l', 'o'};
    CHECK(pr.headerWanted() == 2);
    size_t used = pr.feed(frame, 2);
    CHECK(used == 2);
    CHECK(pr.headerReady());
    CHECK(pr.opcode() == wsframe::kText);
    CHECK(pr.fin());
    CHECK(pr.payloadRemaining() == 5);
    CHECK(pr.feed(frame + 2, 5) == 0);  // payload do caller doc, khong an qua feed()
    CHECK(pr.payloadRemaining() == 5);
    pr.consumePayload(3);
    CHECK(pr.payloadRemaining() == 2);
    pr.consumePayload(2);
    CHECK(pr.payloadRemaining() == 0);
    pr.reset();
    CHECK(pr.headerWanted() == 2);
  }
  // Tung byte mot: parser bao headerWanted dung va khong an payload.
  {
    wsframe::ServerFrameParser pr;
    const uint8_t frame[] = {0x82, 0x7E, 0x01, 0x00};  // binary len 256
    CHECK(pr.feed(frame, 1) == 1);
    CHECK(!pr.headerReady());
    CHECK(pr.headerWanted() == 1);
    CHECK(pr.feed(frame + 1, 1) == 1);
    CHECK(!pr.headerReady());
    CHECK(pr.headerWanted() == 2);
    CHECK(pr.feed(frame + 2, 2) == 2);
    CHECK(pr.headerReady());
    CHECK(pr.opcode() == wsframe::kBinary);
    CHECK(pr.payloadRemaining() == 256);
  }
  // 64-bit length.
  {
    wsframe::ServerFrameParser pr;
    const uint8_t frame[] = {0x82, 0x7F, 0, 0, 0, 0, 0, 1, 0, 0};  // 65536
    CHECK(pr.feed(frame, 10) == 10);
    CHECK(pr.headerReady());
    CHECK(pr.payloadRemaining() == 65536);
  }
  // Close len 2.
  {
    wsframe::ServerFrameParser pr;
    const uint8_t frame[] = {0x88, 0x02, 0x03, 0xE8};
    CHECK(pr.feed(frame, 4) == 2);
    CHECK(pr.headerReady());
    CHECK(pr.opcode() == wsframe::kClose);
    CHECK(pr.payloadRemaining() == 2);
  }
  // Frame server bi mask -> loi.
  {
    wsframe::ServerFrameParser pr;
    const uint8_t frame[] = {0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d};
    pr.feed(frame, 6);
    CHECK(pr.error());
    CHECK(std::string(pr.errorText()) == "server_frame_masked");
  }
  // RSV bit -> loi.
  {
    wsframe::ServerFrameParser pr;
    const uint8_t frame[] = {0xC1, 0x00};
    pr.feed(frame, 2);
    CHECK(pr.error());
    CHECK(std::string(pr.errorText()) == "rsv_not_supported");
  }
  // Fin=0 (fragment) -> loi.
  {
    wsframe::ServerFrameParser pr;
    const uint8_t frame[] = {0x01, 0x00};
    pr.feed(frame, 2);
    CHECK(pr.error());
    CHECK(std::string(pr.errorText()) == "fragmented_not_supported");
  }
  // Control frame > 125 -> loi.
  {
    wsframe::ServerFrameParser pr;
    const uint8_t frame[] = {0x89, 0x7E, 0x00, 0x7E};
    pr.feed(frame, 4);
    CHECK(pr.error());
    CHECK(std::string(pr.errorText()) == "control_too_large");
  }
  // Opcode la -> loi.
  {
    wsframe::ServerFrameParser pr;
    const uint8_t frame[] = {0x83, 0x00};
    pr.feed(frame, 2);
    CHECK(pr.error());
    CHECK(std::string(pr.errorText()) == "invalid_opcode");
  }
  // Oversized text frame (> 32768) -> text_too_large.
  {
    wsframe::ServerFrameParser pr;
    const uint8_t frame[] = {0x81, 0x7E, 0x80, 0x01};  // 32769
    pr.feed(frame, 4);
    CHECK(pr.error());
    CHECK(std::string(pr.errorText()) == "text_too_large");
  }
  // Oversized binary frame (> 65536) -> frame_too_large.
  {
    wsframe::ServerFrameParser pr;
    const uint8_t frame[] = {0x82, 0x7F, 0, 0, 0, 0, 0, 1, 0, 1};  // 65537
    pr.feed(frame, 10);
    CHECK(pr.error());
    CHECK(std::string(pr.errorText()) == "frame_too_large");
  }
  // 64-bit MSB set -> frame_too_large.
  {
    wsframe::ServerFrameParser pr;
    const uint8_t frame[] = {0x82, 0x7F, 0x80, 0, 0, 0, 0, 1, 0, 0};
    pr.feed(frame, 10);
    CHECK(pr.error());
    CHECK(std::string(pr.errorText()) == "frame_too_large");
  }

  if (gFail) {
    std::printf("test_ws_frame: %d failure(s)\n", gFail);
    return 1;
  }
  std::printf("test_ws_frame: OK\n");
  return 0;
}
