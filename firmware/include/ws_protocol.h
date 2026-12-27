#pragma once
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include "kaizen_policy.h"

namespace wsproto {

constexpr const char* kWsGuid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

struct WsUrl {
  char host[128] = {};
  uint16_t port = 443;
  char path[128] = {};
};

struct FrameHeader {
  bool fin = false;
  uint8_t opcode = 0;
  bool masked = false;
  uint64_t payloadLen = 0;
  uint8_t mask[4] = {};
  size_t headerBytes = 0;
};

// Quan ly backoff reconnect WSS (host-testable):
// - Khong reset backoff ngay khi TCP/HTTP 101 mo (tranh loop 5s khi server vua mo da ngat).
// - Chi reset backoff ve baseMs sau khi da nhan hello ack VA phien mo on dinh >= stableMs.
struct ReconnectBackoff {
  unsigned long baseMs = 5000;
  unsigned long maxMs = 60000;
  unsigned long stableMs = 30000;
  unsigned long currentMs = 5000;
  unsigned long lastAttemptMs = 0;
  unsigned long delayMs = 5000;
  unsigned long connectedAtMs = 0;
  bool hasAttempted = false;
  bool isOpen = false;
  bool helloAcked = false;
  bool stabilized = false;

  void init(unsigned long base, unsigned long maxVal, unsigned long stable) {
    baseMs = base;
    maxMs = maxVal;
    stableMs = stable;
    currentMs = delayMs = base;
    lastAttemptMs = 0;
    connectedAtMs = 0;
    hasAttempted = false;
    isOpen = false;
    helloAcked = false;
    stabilized = false;
  }

  bool canAttempt(unsigned long nowMs) const {
    if (isOpen) return false;
    if (!hasAttempted) return true;
    return (nowMs - lastAttemptMs) >= delayMs;
  }

  void onAttemptStart(unsigned long nowMs) {
    hasAttempted = true;
    lastAttemptMs = nowMs;
  }

  void advanceBackoff() {
    if (currentMs >= maxMs) {
      currentMs = maxMs;
      return;
    }
    const unsigned long doubled = currentMs * 2UL;
    currentMs = (doubled > maxMs || doubled < currentMs) ? maxMs : doubled;
  }

  void onConnectFail() {
    isOpen = false;
    helloAcked = false;
    stabilized = false;
    advanceBackoff();
    delayMs = currentMs;
  }

  void onConnectFail(unsigned long now, uint32_t entropy) {
    onConnectFail();
    lastAttemptMs = now;
    hasAttempted = true;
    delayMs = kaizen::jitter(currentMs, entropy);
  }

  void onConnected(unsigned long nowMs) {
    isOpen = true;
    connectedAtMs = nowMs;
    helloAcked = false;
    stabilized = false;
    // Khong reset currentMs tai day!
  }

  void onHelloAck(unsigned long nowMs) {
    if (!isOpen) return;
    helloAcked = true;
    tickOpen(nowMs);
  }

  void tickOpen(unsigned long nowMs) {
    if (!isOpen || !helloAcked || stabilized) return;
    if ((nowMs - connectedAtMs) >= stableMs) {
      currentMs = baseMs;
      stabilized = true;
    }
  }

  void onDisconnect(unsigned long nowMs) {
    if (!isOpen) return;
    tickOpen(nowMs);
    const bool wasStable = stabilized;
    isOpen = false;
    helloAcked = false;
    stabilized = false;
    lastAttemptMs = nowMs;
    hasAttempted = true;
    if (!wasStable) {
      advanceBackoff();
    }
    delayMs = currentMs;
  }

  void onDisconnect(unsigned long now, uint32_t entropy) {
    if (!isOpen) return;
    onDisconnect(now);
    delayMs = kaizen::jitter(currentMs, entropy);
  }
};

// Kiem tra an toan WDT theo tung chang ket noi (TLS connect + HTTP 101 upgrade) khi Render cold-start.
struct WatchdogGuardSim {
  unsigned long timeoutMs = 15000;
  unsigned long lastFeedMs = 0;
  unsigned long maxElapsedMs = 0;
  bool panicked = false;

  void feed(unsigned long nowMs) {
    const unsigned long elapsed = nowMs - lastFeedMs;
    if (elapsed > maxElapsedMs) maxElapsedMs = elapsed;
    if (elapsed >= timeoutMs) panicked = true;
    lastFeedMs = nowMs;
  }

  void advanceStage(unsigned long& nowMs, unsigned long stageDurationMs) {
    if ((nowMs + stageDurationMs) - lastFeedMs >= timeoutMs) {
      panicked = true;
    }
    nowMs += stageDurationMs;
    feed(nowMs);
  }
};

inline bool isProvisionedValue(const char* val) {
  if (!val || val[0] == '\0') return false;
  return std::strcmp(val, "CHANGE_ME") != 0;
}

inline bool isValidRootCaPem(const char* pem) {
  if (!isProvisionedValue(pem)) return false;
  return std::strstr(pem, "-----BEGIN CERTIFICATE-----") != nullptr &&
         std::strstr(pem, "-----END CERTIFICATE-----") != nullptr;
}

inline bool hasControlOrQuote(const char* s) {
  if (!s) return true;
  for (size_t i = 0; s[i] != '\0'; ++i) {
    const unsigned char c = static_cast<unsigned char>(s[i]);
    if (c < 0x20 || c == 0x7F || c == '"' || c == '\\') return true;
  }
  return false;
}

// Chi chap nhan wss:// (cam ws:// plaintext)
inline bool parseWssUrl(const char* url, WsUrl& out) {
  out = WsUrl{};
  if (!url || std::strncmp(url, "wss://", 6) != 0) return false;
  const char* p = url + 6;
  for (size_t i = 0; p[i] != '\0'; ++i) {
    const unsigned char c = static_cast<unsigned char>(p[i]);
    if (c <= 0x20 || c == 0x7F) return false;  // cam khoang trang / CRLF injection
  }
  const char* slash = std::strchr(p, '/');
  const char* hostPortEnd = slash ? slash : (p + std::strlen(p));
  if (hostPortEnd == p) return false;

  const char* colon = nullptr;
  for (const char* q = p; q < hostPortEnd; ++q) {
    if (*q == ':') {
      if (colon != nullptr) return false;  // khong chap nhan nhieu dau :
      colon = q;
    }
  }
  const char* hostEnd = colon ? colon : hostPortEnd;
  const size_t hostLen = static_cast<size_t>(hostEnd - p);
  if (hostLen == 0 || hostLen >= sizeof(out.host)) return false;
  std::memcpy(out.host, p, hostLen);
  out.host[hostLen] = '\0';

  if (colon) {
    const char* portStr = colon + 1;
    if (portStr >= hostPortEnd) return false;
    uint32_t port = 0;
    for (const char* q = portStr; q < hostPortEnd; ++q) {
      if (*q < '0' || *q > '9') return false;
      port = port * 10u + static_cast<uint32_t>(*q - '0');
      if (port > 65535u) return false;
    }
    if (port == 0) return false;
    out.port = static_cast<uint16_t>(port);
  } else {
    out.port = 443;
  }

  if (slash) {
    const size_t pathLen = std::strlen(slash);
    if (pathLen >= sizeof(out.path)) return false;
    std::memcpy(out.path, slash, pathLen + 1);
  } else {
    out.path[0] = '/';
    out.path[1] = '\0';
  }
  return true;
}

inline uint32_t rotl32(uint32_t v, unsigned int bits) {
  return (v << bits) | (v >> (32u - bits));
}

inline void sha1Transform(uint32_t state[5], const uint8_t block[64]) {
  uint32_t w[80];
  for (int i = 0; i < 16; ++i) {
    w[i] = (static_cast<uint32_t>(block[i * 4 + 0]) << 24) |
           (static_cast<uint32_t>(block[i * 4 + 1]) << 16) |
           (static_cast<uint32_t>(block[i * 4 + 2]) << 8) |
           static_cast<uint32_t>(block[i * 4 + 3]);
  }
  for (int i = 16; i < 80; ++i) {
    w[i] = rotl32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
  }
  uint32_t a = state[0], b = state[1], c = state[2], d = state[3], e = state[4];
  for (int i = 0; i < 80; ++i) {
    uint32_t f = 0, k = 0;
    if (i < 20) {
      f = (b & c) | ((~b) & d);
      k = 0x5A827999u;
    } else if (i < 40) {
      f = b ^ c ^ d;
      k = 0x6ED9EBA1u;
    } else if (i < 60) {
      f = (b & c) | (b & d) | (c & d);
      k = 0x8F1BBCDCu;
    } else {
      f = b ^ c ^ d;
      k = 0xCA62C1D6u;
    }
    const uint32_t temp = rotl32(a, 5) + f + e + k + w[i];
    e = d;
    d = c;
    c = rotl32(b, 30);
    b = a;
    a = temp;
  }
  state[0] += a;
  state[1] += b;
  state[2] += c;
  state[3] += d;
  state[4] += e;
}

inline void sha1(const uint8_t* data, size_t len, uint8_t out[20]) {
  uint32_t h[5] = {0x67452301u, 0xEFCDAB89u, 0x98BADCFEu, 0x10325476u, 0xC3D2E1F0u};
  const size_t fullBlocks = len / 64;
  for (size_t b = 0; b < fullBlocks; ++b) sha1Transform(h, data + b * 64);

  uint8_t tail[128] = {};
  const size_t rem = len % 64;
  if (rem > 0) std::memcpy(tail, data + fullBlocks * 64, rem);
  tail[rem] = 0x80;
  const size_t tailBlocks = (rem < 56) ? 1 : 2;
  const size_t lenOff = tailBlocks * 64 - 8;
  const uint64_t bitLen = static_cast<uint64_t>(len) * 8ULL;
  for (int i = 0; i < 8; ++i) {
    tail[lenOff + static_cast<size_t>(i)] = static_cast<uint8_t>((bitLen >> (56 - i * 8)) & 0xFFu);
  }
  for (size_t b = 0; b < tailBlocks; ++b) sha1Transform(h, tail + b * 64);

  for (int i = 0; i < 5; ++i) {
    out[i * 4 + 0] = static_cast<uint8_t>((h[i] >> 24) & 0xFFu);
    out[i * 4 + 1] = static_cast<uint8_t>((h[i] >> 16) & 0xFFu);
    out[i * 4 + 2] = static_cast<uint8_t>((h[i] >> 8) & 0xFFu);
    out[i * 4 + 3] = static_cast<uint8_t>(h[i] & 0xFFu);
  }
}

inline size_t base64Encode(const uint8_t* in, size_t len, char* out, size_t outSize) {
  static constexpr char kTab[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const size_t needed = ((len + 2) / 3) * 4;
  if (!out || outSize <= needed) return 0;
  size_t oi = 0;
  for (size_t i = 0; i < len; i += 3) {
    const uint32_t a = in[i];
    const uint32_t b = (i + 1 < len) ? in[i + 1] : 0;
    const uint32_t c = (i + 2 < len) ? in[i + 2] : 0;
    const uint32_t t = (a << 16) | (b << 8) | c;
    out[oi++] = kTab[(t >> 18) & 0x3Fu];
    out[oi++] = kTab[(t >> 12) & 0x3Fu];
    out[oi++] = (i + 1 < len) ? kTab[(t >> 6) & 0x3Fu] : '=';
    out[oi++] = (i + 2 < len) ? kTab[t & 0x3Fu] : '=';
  }
  out[oi] = '\0';
  return oi;
}

inline bool computeWsAcceptKey(const char* clientKey, char* outBuf, size_t outSize) {
  if (!clientKey || outSize < 29) return false;
  const size_t keyLen = std::strlen(clientKey);
  const size_t guidLen = std::strlen(kWsGuid);
  if (keyLen == 0 || keyLen + guidLen > 128) return false;
  uint8_t combined[128];
  std::memcpy(combined, clientKey, keyLen);
  std::memcpy(combined + keyLen, kWsGuid, guidLen);
  uint8_t digest[20];
  sha1(combined, keyLen + guidLen, digest);
  return base64Encode(digest, 20, outBuf, outSize) == 28;
}

// Dong goi header frame RFC6455 tu client (FIN=1, MASK=1)
inline size_t encodeClientFrameHeader(uint8_t opcode, size_t payloadLen,
                                      const uint8_t mask[4], uint8_t* out) {
  out[0] = static_cast<uint8_t>(0x80u | (opcode & 0x0Fu));
  size_t pos = 1;
  if (payloadLen <= 125) {
    out[pos++] = static_cast<uint8_t>(0x80u | payloadLen);
  } else if (payloadLen <= 65535) {
    out[pos++] = static_cast<uint8_t>(0x80u | 126u);
    out[pos++] = static_cast<uint8_t>((payloadLen >> 8) & 0xFFu);
    out[pos++] = static_cast<uint8_t>(payloadLen & 0xFFu);
  } else {
    out[pos++] = static_cast<uint8_t>(0x80u | 127u);
    const uint64_t len64 = static_cast<uint64_t>(payloadLen);
    for (int i = 7; i >= 0; --i) {
      out[pos++] = static_cast<uint8_t>((len64 >> (i * 8)) & 0xFFu);
    }
  }
  std::memcpy(out + pos, mask, 4);
  return pos + 4;
}

inline void applyWsMask(uint8_t* data, size_t len, const uint8_t mask[4], size_t offset = 0) {
  for (size_t i = 0; i < len; ++i) {
    data[i] ^= mask[(offset + i) & 3u];
  }
}

// Tra ve: 1 = du header, 0 = thieu byte, -1 = loi giao thuc
inline int parseServerFrameHeader(const uint8_t* buf, size_t len, FrameHeader& out) {
  if (len < 2) return 0;
  if ((buf[0] & 0x70u) != 0) return -1;  // RSV bits phai bang 0
  out.fin = (buf[0] & 0x80u) != 0;
  out.opcode = buf[0] & 0x0Fu;
  out.masked = (buf[1] & 0x80u) != 0;
  uint64_t plen = buf[1] & 0x7Fu;
  size_t pos = 2;
  if (plen == 126) {
    if (len < pos + 2) return 0;
    plen = (static_cast<uint64_t>(buf[pos]) << 8) | static_cast<uint64_t>(buf[pos + 1]);
    pos += 2;
  } else if (plen == 127) {
    if (len < pos + 8) return 0;
    if ((buf[pos] & 0x80u) != 0) return -1;  // MSB bit phai la 0 theo RFC6455
    plen = 0;
    for (int i = 0; i < 8; ++i) plen = (plen << 8) | static_cast<uint64_t>(buf[pos + static_cast<size_t>(i)]);
    pos += 8;
  }
  if (out.masked) {
    if (len < pos + 4) return 0;
    std::memcpy(out.mask, buf + pos, 4);
    pos += 4;
  }
  out.payloadLen = plen;
  out.headerBytes = pos;
  return 1;
}

// Khop schema server/audio.js (/ws/audio): hello, listen.start, listen.stop, abort
inline size_t buildHelloJson(char* out, size_t outSize, const char* source, const char* target,
                             int sampleRate = 16000, int frameDurationMs = 20) {
  if (!out || outSize == 0) return 0;
  if (!source || !source[0] || !target || !target[0]) return 0;
  if (hasControlOrQuote(source) || hasControlOrQuote(target)) return 0;
  if (std::strcmp(source, target) == 0) return 0;
  const int n = std::snprintf(
      out, outSize,
      "{\"type\":\"hello\",\"source\":\"%s\",\"target\":\"%s\","
      "\"audio_params\":{\"format\":\"pcm16\",\"sample_rate\":%d,\"channels\":1,\"frame_duration\":%d}}",
      source, target, sampleRate, frameDurationMs);
  if (n < 0 || static_cast<size_t>(n) >= outSize) return 0;
  return static_cast<size_t>(n);
}

inline size_t buildListenStartJson(char* out, size_t outSize, const char* source, const char* target,
                                   const char* turnId = nullptr,
                                   int sampleRate = 16000, int frameDurationMs = 20) {
  if (!out || outSize == 0) return 0;
  if (!source || !source[0] || !target || !target[0]) return 0;
  if (hasControlOrQuote(source) || hasControlOrQuote(target)) return 0;
  if (std::strcmp(source, target) == 0) return 0;
  if (turnId && turnId[0] && hasControlOrQuote(turnId)) return 0;
  int n = 0;
  if (turnId && turnId[0]) {
    n = std::snprintf(
        out, outSize,
        "{\"type\":\"listen\",\"state\":\"start\",\"source\":\"%s\",\"target\":\"%s\",\"turn_id\":\"%s\","
        "\"audio_params\":{\"format\":\"pcm16\",\"sample_rate\":%d,\"channels\":1,\"frame_duration\":%d}}",
        source, target, turnId, sampleRate, frameDurationMs);
  } else {
    n = std::snprintf(
        out, outSize,
        "{\"type\":\"listen\",\"state\":\"start\",\"source\":\"%s\",\"target\":\"%s\","
        "\"audio_params\":{\"format\":\"pcm16\",\"sample_rate\":%d,\"channels\":1,\"frame_duration\":%d}}",
        source, target, sampleRate, frameDurationMs);
  }
  if (n < 0 || static_cast<size_t>(n) >= outSize) return 0;
  return static_cast<size_t>(n);
}

inline size_t buildListenStopJson(char* out, size_t outSize, const char* turnId = nullptr) {
  if (!out || outSize == 0) return 0;
  if (turnId && turnId[0] && hasControlOrQuote(turnId)) return 0;
  const int n = (turnId && turnId[0])
      ? std::snprintf(out, outSize, "{\"type\":\"listen\",\"state\":\"stop\",\"turn_id\":\"%s\"}", turnId)
      : std::snprintf(out, outSize, "{\"type\":\"listen\",\"state\":\"stop\"}");
  if (n < 0 || static_cast<size_t>(n) >= outSize) return 0;
  return static_cast<size_t>(n);
}

inline size_t buildAbortJson(char* out, size_t outSize, const char* turnId = nullptr) {
  if (!out || outSize == 0) return 0;
  if (turnId && turnId[0] && hasControlOrQuote(turnId)) return 0;
  const int n = (turnId && turnId[0])
      ? std::snprintf(out, outSize, "{\"type\":\"abort\",\"turn_id\":\"%s\"}", turnId)
      : std::snprintf(out, outSize, "{\"type\":\"abort\"}");
  if (n < 0 || static_cast<size_t>(n) >= outSize) return 0;
  return static_cast<size_t>(n);
}

}  // namespace wsproto
