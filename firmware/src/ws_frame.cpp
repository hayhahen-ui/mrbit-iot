#include "ws_frame.h"

#include <cstring>

namespace wsframe {
namespace {

inline uint32_t rotl32(uint32_t x, int n) { return (x << n) | (x >> (32 - n)); }

struct Sha1Ctx {
  uint32_t h[5] = {0x67452301u, 0xEFCDAB89u, 0x98BADCFEu, 0x10325476u, 0xC3D2E1F0u};
  uint64_t bits = 0;
  uint8_t buf[64] = {0};
  size_t bufLen = 0;

  void block(const uint8_t* p) {
    static const uint32_t K[4] = {0x5A827999u, 0x6ED9EBA1u, 0x8F1BBCDCu, 0xCA62C1D6u};
    uint32_t w[80];
    for (int i = 0; i < 16; ++i) {
      w[i] = (static_cast<uint32_t>(p[i * 4]) << 24) | (static_cast<uint32_t>(p[i * 4 + 1]) << 16) |
             (static_cast<uint32_t>(p[i * 4 + 2]) << 8) | static_cast<uint32_t>(p[i * 4 + 3]);
    }
    for (int i = 16; i < 80; ++i) w[i] = rotl32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
    for (int i = 0; i < 80; ++i) {
      uint32_t f = 0;
      if (i < 20) f = (b & c) | ((~b) & d);
      else if (i < 40) f = b ^ c ^ d;
      else if (i < 60) f = (b & c) | (b & d) | (c & d);
      else f = b ^ c ^ d;
      const uint32_t t = rotl32(a, 5) + f + e + K[i / 20] + w[i];
      e = d;
      d = c;
      c = rotl32(b, 30);
      b = a;
      a = t;
    }
    h[0] += a;
    h[1] += b;
    h[2] += c;
    h[3] += d;
    h[4] += e;
  }

  void update(const uint8_t* p, size_t n) {
    bits += static_cast<uint64_t>(n) * 8;
    while (n > 0) {
      size_t take = 64 - bufLen;
      if (take > n) take = n;
      std::memcpy(buf + bufLen, p, take);
      bufLen += take;
      p += take;
      n -= take;
      if (bufLen == 64) {
        block(buf);
        bufLen = 0;
      }
    }
  }

  void final(uint8_t out[20]) {
    const uint64_t totalBits = bits;
    uint8_t tail[136] = {0};
    size_t idx = 0;
    tail[idx++] = 0x80;
    const size_t zeros = (bufLen < 56) ? (55 - bufLen) : (119 - bufLen);
    idx += zeros;
    for (int i = 7; i >= 0; --i) tail[idx++] = static_cast<uint8_t>(totalBits >> (8 * i));
    update(tail, idx);
    for (int i = 0; i < 5; ++i) {
      out[i * 4] = static_cast<uint8_t>(h[i] >> 24);
      out[i * 4 + 1] = static_cast<uint8_t>(h[i] >> 16);
      out[i * 4 + 2] = static_cast<uint8_t>(h[i] >> 8);
      out[i * 4 + 3] = static_cast<uint8_t>(h[i]);
    }
  }
};

std::string kAcceptGuid() { return "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"; }

}  // namespace

void sha1(const uint8_t* data, size_t len, uint8_t out[20]) {
  Sha1Ctx ctx;
  if (len) ctx.update(data, len);
  ctx.final(out);
}

std::string base64Encode(const uint8_t* data, size_t n) {
  static const char* kTable = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve(((n + 2) / 3) * 4);
  for (size_t i = 0; i < n; i += 3) {
    uint32_t v = static_cast<uint32_t>(data[i]) << 16;
    if (i + 1 < n) v |= static_cast<uint32_t>(data[i + 1]) << 8;
    if (i + 2 < n) v |= static_cast<uint32_t>(data[i + 2]);
    out.push_back(kTable[(v >> 18) & 0x3F]);
    out.push_back(kTable[(v >> 12) & 0x3F]);
    out.push_back(i + 1 < n ? kTable[(v >> 6) & 0x3F] : '=');
    out.push_back(i + 2 < n ? kTable[v & 0x3F] : '=');
  }
  return out;
}

std::string acceptKey(const std::string& clientKey) {
  const std::string in = clientKey + kAcceptGuid();
  uint8_t digest[20];
  sha1(reinterpret_cast<const uint8_t*>(in.data()), in.size(), digest);
  return base64Encode(digest, sizeof(digest));
}

std::string encodeClientFrame(uint8_t opcode, const uint8_t* payload, size_t len, uint32_t maskKey) {
  std::string out;
  out.reserve(len + 14);
  out.push_back(static_cast<char>(0x80 | (opcode & 0x0F)));  // FIN=1, RSV=0
  const uint8_t maskBit = 0x80;                             // client MUST mask
  if (len < 126) {
    out.push_back(static_cast<char>(maskBit | len));
  } else if (len < 65536) {
    out.push_back(static_cast<char>(maskBit | 126));
    out.push_back(static_cast<char>((len >> 8) & 0xFF));
    out.push_back(static_cast<char>(len & 0xFF));
  } else {
    out.push_back(static_cast<char>(maskBit | 127));
    for (int i = 7; i >= 0; --i) out.push_back(static_cast<char>((static_cast<uint64_t>(len) >> (8 * i)) & 0xFF));
  }
  const uint8_t mk[4] = {static_cast<uint8_t>(maskKey >> 24), static_cast<uint8_t>(maskKey >> 16),
                         static_cast<uint8_t>(maskKey >> 8), static_cast<uint8_t>(maskKey)};
  out.append(reinterpret_cast<const char*>(mk), 4);
  for (size_t i = 0; i < len; ++i) {
    out.push_back(static_cast<char>(payload[i] ^ mk[i % 4]));
  }
  return out;
}

void ServerFrameParser::reset() {
  state_ = kHeader;
  hdrLen_ = 0;
  hdrNeed_ = 2;
  opcode_ = 0;
  fin_ = false;
  remaining_ = 0;
  err_[0] = '\0';
}

void ServerFrameParser::fail_(const char* msg) {
  state_ = kError;
  std::strncpy(err_, msg, sizeof(err_) - 1);
  err_[sizeof(err_) - 1] = '\0';
}

size_t ServerFrameParser::feed(const uint8_t* data, size_t n) {
  if (state_ != kHeader) return 0;  // kPayload: caller doc payload va goi consumePayload()
  size_t used = 0;
  while (used < n && state_ == kHeader) {
    hdr_[hdrLen_++] = data[used++];
    if (hdrLen_ == 2) {
      const uint8_t b0 = hdr_[0], b1 = hdr_[1];
      fin_ = (b0 & 0x80) != 0;
      if ((b0 & 0x70) != 0) return fail_("rsv_not_supported"), used;
      opcode_ = b0 & 0x0F;
      if (opcode_ != kText && opcode_ != kBinary && opcode_ != kClose && opcode_ != kPing && opcode_ != kPong) {
        return fail_("invalid_opcode"), used;
      }
      if (!fin_) return fail_("fragmented_not_supported"), used;
      if ((b1 & 0x80) != 0) return fail_("server_frame_masked"), used;
      const uint8_t len7 = b1 & 0x7F;
      if (len7 == 126) {
        hdrNeed_ = 4;
      } else if (len7 == 127) {
        hdrNeed_ = 10;
      } else {
        remaining_ = len7;
        if (opcode_ >= 8 && remaining_ > 125) return fail_("control_too_large"), used;
        state_ = kPayload;
      }
    } else if (hdrLen_ == hdrNeed_ && hdrNeed_ == 4) {
      remaining_ = (static_cast<uint64_t>(hdr_[2]) << 8) | hdr_[3];
      if (opcode_ >= 8 && remaining_ > 125) return fail_("control_too_large"), used;
      if (remaining_ < 126) return fail_("non_minimal_length"), used;
      if (opcode_ == kText && remaining_ > kMaxTextPayload) return fail_("text_too_large"), used;
      if (opcode_ == kBinary && remaining_ > kMaxBinaryPayload) return fail_("frame_too_large"), used;
      state_ = kPayload;
    } else if (hdrLen_ == 10) {
      if ((hdr_[2] & 0x80) != 0) return fail_("frame_too_large"), used;
      uint64_t v = 0;
      for (int i = 2; i < 10; ++i) v = (v << 8) | hdr_[i];
      remaining_ = v;
      if (opcode_ >= 8 && remaining_ > 125) return fail_("control_too_large"), used;
      if (v < 65536ull) return fail_("non_minimal_length"), used;
      if (opcode_ == kText && v > kMaxTextPayload) return fail_("text_too_large"), used;
      if (v > kMaxBinaryPayload) return fail_("frame_too_large"), used;
      state_ = kPayload;
    }
  }
  return used;
}

}  // namespace wsframe
