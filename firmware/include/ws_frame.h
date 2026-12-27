#pragma once
#include <cstddef>
#include <cstdint>
#include <string>
// Codec WebSocket RFC6455 phia client, thuan C++ (host-testable).
// Client PHAI mask moi frame gui di; frame tu server PHAI khong mask.

namespace wsframe {
enum Opcode : uint8_t { kContinuation = 0, kText = 1, kBinary = 2, kClose = 8, kPing = 9, kPong = 10 };

// Translation includes both text and translatedText. Allow UTF-8 and JSON escaping.
constexpr size_t kMaxTextPayload = 32768;
// Binary PCM/control frames from server are bounded to 64 KiB on ESP32-S3 SRAM.
constexpr size_t kMaxBinaryPayload = 65536;

std::string base64Encode(const uint8_t* data, size_t n);
void sha1(const uint8_t* data, size_t len, uint8_t out[20]);
// RFC6455 4.2.2: base64(SHA1(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
std::string acceptKey(const std::string& clientKey);

// Dong goi frame client (fin=1, rsv=0, MASK=1). Ho tro payload < 126, < 65536, lon hon.
std::string encodeClientFrame(uint8_t opcode, const uint8_t* payload, size_t len, uint32_t maskKey);

// Doc frame tu server: header -> payload tung phan (khong cap phat payload).
class ServerFrameParser {
 public:
  enum State { kHeader, kPayload, kError };
  // Chi an byte header (toi da headerWanted()); sau khi headerReady() tra ve 0.
  // Caller doc payload truc tiep tu socket theo payloadRemaining() roi goi consumePayload().
  size_t feed(const uint8_t* data, size_t n);
  bool headerReady() const { return state_ == kPayload; }
  bool error() const { return state_ == kError; }
  const char* errorText() const { return err_; }
  uint8_t opcode() const { return opcode_; }
  bool fin() const { return fin_; }
  uint64_t payloadRemaining() const { return remaining_; }
  void consumePayload(uint64_t n) { remaining_ -= n; }
  // So byte header con thieu (khi kHeader) de caller doc vua du, khong lot payload.
  size_t headerWanted() const { return state_ == kHeader ? (hdrNeed_ - hdrLen_) : 0; }
  void reset();
 private:
  void fail_(const char* msg);
  State state_ = kHeader;
  uint8_t hdr_[10] = {0};
  size_t hdrLen_ = 0;
  size_t hdrNeed_ = 2;
  uint8_t opcode_ = 0;
  bool fin_ = false;
  uint64_t remaining_ = 0;
  char err_[40] = {0};
};
}  // namespace wsframe
