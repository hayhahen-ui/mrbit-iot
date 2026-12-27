#include "ota.h"

#include <cstring>

#include "power_policy.h"

#ifdef ARDUINO
#include <mbedtls/md.h>
#include <mbedtls/pk.h>
#endif

namespace ota {
namespace {

constexpr uint32_t kSha256K[64] = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
    0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
    0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
    0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
    0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
    0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
    0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u};

inline uint32_t rotr32(uint32_t x, unsigned n) { return (x >> n) | (x << (32u - n)); }

int hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

bool validCaPem(const char* pem) {
  if (!pem || !pem[0] || std::strcmp(pem, "CHANGE_ME") == 0) return false;
  const size_t len = std::strlen(pem);
  if (len > 16384) return false;
  return std::strstr(pem, "-----BEGIN CERTIFICATE-----") != nullptr &&
         std::strstr(pem, "-----END CERTIFICATE-----") != nullptr;
}

bool defaultVerifySignature(const char* publicKeyPem,
                            const uint8_t sha256Digest[32],
                            const uint8_t* sig,
                            size_t sigLen) {
#ifdef ARDUINO
  if (!publicKeyPem || !sha256Digest || !sig || sigLen == 0) return false;
  mbedtls_pk_context pk;
  mbedtls_pk_init(&pk);
  const int parseRc = mbedtls_pk_parse_public_key(
      &pk, reinterpret_cast<const unsigned char*>(publicKeyPem), std::strlen(publicKeyPem) + 1);
  if (parseRc != 0) {
    mbedtls_pk_free(&pk);
    return false;
  }
  const int verifyRc = mbedtls_pk_verify(&pk, MBEDTLS_MD_SHA256, sha256Digest, 32, sig, sigLen);
  mbedtls_pk_free(&pk);
  return verifyRc == 0;
#else
  (void)publicKeyPem;
  (void)sha256Digest;
  (void)sig;
  (void)sigLen;
  return false;
#endif
}

}  // namespace

const char* errorCode(Error e) {
  switch (e) {
    case Error::Ok: return "ok";
    case Error::HttpsRequired: return "ota_https_required";
    case Error::InvalidUrl: return "ota_invalid_url";
    case Error::MissingCaCert: return "ota_missing_ca_cert";
    case Error::BatteryTooLow: return "ota_battery_too_low";
    case Error::InvalidHashFormat: return "ota_hash_missing";
    case Error::InvalidSize: return "ota_size_invalid";
    case Error::SizeOverflow: return "ota_size_exceeded";
    case Error::InvalidEspHeader: return "ota_image_invalid";
    case Error::EmbeddedHashMismatch: return "ota_embedded_hash_mismatch";
    case Error::HashMismatch: return "ota_hash_mismatch";
    case Error::SignatureRequired: return "ota_signature_missing";
    case Error::SignatureInvalid: return "ota_signature_invalid";
    case Error::PublicKeyRequired: return "ota_public_key_missing";
    case Error::WriterBeginFailed: return "ota_writer_begin_failed";
    case Error::WriterWriteFailed: return "ota_writer_write_failed";
    case Error::WriterCommitFailed: return "ota_writer_commit_failed";
    case Error::InvalidState: return "ota_invalid_state";
  }
  return "ota_unknown_error";
}

Error parseHttpsUrl(const char* url, HttpsUrl* out) {
  if (out) *out = HttpsUrl{};
  if (!url || !url[0]) return Error::InvalidUrl;
  for (size_t i = 0; url[i] != '\0'; ++i) {
    const unsigned char c = static_cast<unsigned char>(url[i]);
    if (c <= 0x20 || c >= 0x7F) return Error::InvalidUrl;
  }
  if (std::strncmp(url, "https://", 8) != 0) {
    // Phan biet ro giao thuc khong ma hoa (http://, ws://, ftp://...) voi URL sai cu phap
    if (std::strstr(url, "://") != nullptr) return Error::HttpsRequired;
    return Error::InvalidUrl;
  }

  const char* p = url + 8;
  const char* slash = std::strchr(p, '/');
  const char* hostPortEnd = slash ? slash : (p + std::strlen(p));
  if (hostPortEnd == p) return Error::InvalidUrl;

  const char* colon = nullptr;
  for (const char* q = p; q < hostPortEnd; ++q) {
    if (*q == '@' || *q == '#' || *q == '?') return Error::InvalidUrl;
    if (*q == ':') {
      if (colon != nullptr) return Error::InvalidUrl;
      colon = q;
    }
  }

  const char* hostEnd = colon ? colon : hostPortEnd;
  const size_t hostLen = static_cast<size_t>(hostEnd - p);
  if (hostLen == 0 || hostLen > 128) return Error::InvalidUrl;

  uint16_t port = 443;
  if (colon) {
    const char* portStr = colon + 1;
    if (portStr >= hostPortEnd) return Error::InvalidUrl;
    uint32_t parsedPort = 0;
    for (const char* q = portStr; q < hostPortEnd; ++q) {
      if (*q < '0' || *q > '9') return Error::InvalidUrl;
      parsedPort = parsedPort * 10u + static_cast<uint32_t>(*q - '0');
      if (parsedPort > 65535u) return Error::InvalidUrl;
    }
    if (parsedPort == 0) return Error::InvalidUrl;
    port = static_cast<uint16_t>(parsedPort);
  }

  std::string path = slash ? std::string(slash) : std::string("/");
  if (path.empty() || path.size() > 256 || path.find('#') != std::string::npos) {
    return Error::InvalidUrl;
  }

  if (out) {
    out->host.assign(p, hostLen);
    out->port = port;
    out->path = path;
  }
  return Error::Ok;
}

void Sha256::reset() {
  state_[0] = 0x6a09e667u;
  state_[1] = 0xbb67ae85u;
  state_[2] = 0x3c6ef372u;
  state_[3] = 0xa54ff53au;
  state_[4] = 0x510e527fu;
  state_[5] = 0x9b05688cu;
  state_[6] = 0x1f83d9abu;
  state_[7] = 0x5be0cd19u;
  totalBytes_ = 0;
  bufLen_ = 0;
}

void Sha256::transform_(const uint8_t block[64]) {
  uint32_t w[64];
  for (int i = 0; i < 16; ++i) {
    w[i] = (static_cast<uint32_t>(block[i * 4]) << 24) |
           (static_cast<uint32_t>(block[i * 4 + 1]) << 16) |
           (static_cast<uint32_t>(block[i * 4 + 2]) << 8) |
           static_cast<uint32_t>(block[i * 4 + 3]);
  }
  for (int i = 16; i < 64; ++i) {
    const uint32_t s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
    const uint32_t s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
    w[i] = w[i - 16] + s0 + w[i - 7] + s1;
  }

  uint32_t a = state_[0];
  uint32_t b = state_[1];
  uint32_t c = state_[2];
  uint32_t d = state_[3];
  uint32_t e = state_[4];
  uint32_t f = state_[5];
  uint32_t g = state_[6];
  uint32_t h = state_[7];

  for (int i = 0; i < 64; ++i) {
    const uint32_t S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
    const uint32_t ch = (e & f) ^ ((~e) & g);
    const uint32_t temp1 = h + S1 + ch + kSha256K[i] + w[i];
    const uint32_t S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
    const uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
    const uint32_t temp2 = S0 + maj;

    h = g;
    g = f;
    f = e;
    e = d + temp1;
    d = c;
    c = b;
    b = a;
    a = temp1 + temp2;
  }

  state_[0] += a;
  state_[1] += b;
  state_[2] += c;
  state_[3] += d;
  state_[4] += e;
  state_[5] += f;
  state_[6] += g;
  state_[7] += h;
}

void Sha256::update(const uint8_t* data, size_t len) {
  if (!data || len == 0) return;
  totalBytes_ += len;
  while (len > 0) {
    size_t take = 64 - bufLen_;
    if (take > len) take = len;
    std::memcpy(buf_ + bufLen_, data, take);
    bufLen_ += take;
    data += take;
    len -= take;
    if (bufLen_ == 64) {
      transform_(buf_);
      bufLen_ = 0;
    }
  }
}

void Sha256::final(uint8_t out[32]) {
  const uint64_t totalBits = totalBytes_ * 8ULL;
  uint8_t pad[128] = {};
  size_t padLen = 0;
  pad[padLen++] = 0x80;
  const size_t zeroCount = (bufLen_ < 56) ? (55 - bufLen_) : (119 - bufLen_);
  padLen += zeroCount;
  for (int i = 7; i >= 0; --i) {
    pad[padLen++] = static_cast<uint8_t>((totalBits >> (i * 8)) & 0xFFu);
  }
  update(pad, padLen);
  for (int i = 0; i < 8; ++i) {
    out[i * 4] = static_cast<uint8_t>((state_[i] >> 24) & 0xFFu);
    out[i * 4 + 1] = static_cast<uint8_t>((state_[i] >> 16) & 0xFFu);
    out[i * 4 + 2] = static_cast<uint8_t>((state_[i] >> 8) & 0xFFu);
    out[i * 4 + 3] = static_cast<uint8_t>(state_[i] & 0xFFu);
  }
}

std::string Sha256::toHex(const uint8_t digest[32]) {
  static const char* kHex = "0123456789abcdef";
  std::string out;
  out.reserve(64);
  for (size_t i = 0; i < 32; ++i) {
    out.push_back(kHex[(digest[i] >> 4) & 0x0Fu]);
    out.push_back(kHex[digest[i] & 0x0Fu]);
  }
  return out;
}

bool Sha256::parseHex(const char* hex64, uint8_t out[32]) {
  if (!hex64 || !out) return false;
  if (std::strlen(hex64) != 64) return false;
  for (size_t i = 0; i < 32; ++i) {
    const int hi = hexVal(hex64[i * 2]);
    const int lo = hexVal(hex64[i * 2 + 1]);
    if (hi < 0 || lo < 0) return false;
    out[i] = static_cast<uint8_t>((hi << 4) | lo);
  }
  return true;
}

bool Sha256::constantTimeEquals(const uint8_t a[32], const uint8_t b[32]) {
  uint8_t diff = 0;
  for (size_t i = 0; i < 32; ++i) diff |= static_cast<uint8_t>(a[i] ^ b[i]);
  return diff == 0;
}

Error inspectEsp32S3AppHeader(const uint8_t* header, size_t len, bool* hashAppendedOut) {
  if (!header || len < 24) return Error::InvalidEspHeader;
  if (header[0] != kEspImageMagic) return Error::InvalidEspHeader;
  const uint8_t segments = header[1];
  if (segments < 1 || segments > 16) return Error::InvalidEspHeader;
  const uint8_t sizeNibble = static_cast<uint8_t>((header[3] >> 4) & 0x0Fu);
  if (sizeNibble != kFlashSize16MbNibble) return Error::InvalidEspHeader;
  const uint16_t chipId =
      static_cast<uint16_t>(header[12]) | (static_cast<uint16_t>(header[13]) << 8);
  if (chipId != kEsp32S3ChipId) return Error::InvalidEspHeader;
  if (hashAppendedOut) *hashAppendedOut = (header[23] == 1);
  return Error::Ok;
}

Error InstallSession::fail_(Error err) {
  abort();
  return err;
}

void InstallSession::abort() {
  if (active_ && writer_) {
    writer_->abort();
  }
  active_ = false;
  committed_ = false;
  writer_ = nullptr;
}

Error InstallSession::begin(const Manifest& manifest,
                            SlotWriter* writer,
                            SignatureVerifierFn sigVerifier) {
  abort();
  if (!writer) return Error::InvalidState;

  if (!power::policyForPercent(manifest.batteryPercent).allowOta) {
    return Error::BatteryTooLow;
  }

  HttpsUrl parsed;
  const Error urlErr = parseHttpsUrl(manifest.url, &parsed);
  if (urlErr != Error::Ok) return urlErr;

  if (!validCaPem(manifest.caPem)) return Error::MissingCaCert;
  if (!Sha256::parseHex(manifest.expectedSha256, expectedDigest_)) {
    return Error::InvalidHashFormat;
  }
  if (manifest.expectedSize <= 32) return Error::InvalidSize;
  if (manifest.expectedSize > kMaxAppBytes) return Error::SizeOverflow;

  const bool hasKey = manifest.publicKeyPem && manifest.publicKeyPem[0] != '\0';
  const bool hasSig = manifest.signature != nullptr && manifest.signatureLen > 0;
  if ((manifest.requireSignature || hasKey) && !hasSig) {
    return Error::SignatureRequired;
  }
  if (hasSig && !hasKey) {
    return Error::PublicKeyRequired;
  }

  if (!writer->begin(manifest.expectedSize)) {
    return Error::WriterBeginFailed;
  }

  writer_ = writer;
  sigVerifier_ = sigVerifier ? sigVerifier : defaultVerifySignature;
  expectedSize_ = manifest.expectedSize;
  written_ = 0;
  publicKeyPem_ = hasKey ? manifest.publicKeyPem : "";
  hasSignature_ = hasSig;
  requireSignature_ = manifest.requireSignature || hasKey;
  if (hasSig) {
    signatureBytes_.assign(reinterpret_cast<const char*>(manifest.signature), manifest.signatureLen);
  } else {
    signatureBytes_.clear();
  }

  fullHash_.reset();
  bodyHash_.reset();
  headerLen_ = 0;
  headerChecked_ = false;
  hashAppended_ = false;
  tailLen_ = 0;
  active_ = true;
  committed_ = false;
  return Error::Ok;
}

Error InstallSession::writeChunk(const uint8_t* data, size_t len) {
  if (!active_ || !writer_) return Error::InvalidState;
  if (len == 0) return Error::Ok;
  if (!data) return fail_(Error::InvalidState);
  if (written_ + len > expectedSize_ || written_ + len > kMaxAppBytes) {
    return fail_(Error::SizeOverflow);
  }

  if (!headerChecked_) {
    const size_t copyN = (len < (sizeof(headerBuf_) - headerLen_))
                             ? len
                             : (sizeof(headerBuf_) - headerLen_);
    std::memcpy(headerBuf_ + headerLen_, data, copyN);
    headerLen_ += copyN;
    if (headerLen_ >= 24) {
      const Error hdrErr = inspectEsp32S3AppHeader(headerBuf_, headerLen_, &hashAppended_);
      if (hdrErr != Error::Ok) return fail_(hdrErr);
      headerChecked_ = true;
    }
  }

  fullHash_.update(data, len);

  // Duy tri cua so trượt 32 byte cuoi de bam bodyHash_ (khong gom 32 byte footer SHA-256 ESP32-S3)
  if (tailLen_ + len <= 32) {
    std::memcpy(tailBuf_ + tailLen_, data, len);
    tailLen_ += len;
  } else if (len >= 32) {
    if (tailLen_ > 0) bodyHash_.update(tailBuf_, tailLen_);
    if (len > 32) bodyHash_.update(data, len - 32);
    std::memcpy(tailBuf_, data + (len - 32), 32);
    tailLen_ = 32;
  } else {
    const size_t spill = tailLen_ + len - 32;
    bodyHash_.update(tailBuf_, spill);
    std::memmove(tailBuf_, tailBuf_ + spill, tailLen_ - spill);
    std::memcpy(tailBuf_ + (tailLen_ - spill), data, len);
    tailLen_ = 32;
  }

  if (!writer_->write(data, len)) {
    return fail_(Error::WriterWriteFailed);
  }
  written_ += len;
  return Error::Ok;
}

Error InstallSession::verifyAndCommit() {
  if (!active_ || !writer_) return Error::InvalidState;
  if (written_ != expectedSize_ || !headerChecked_) {
    return fail_(Error::InvalidSize);
  }

  if (hashAppended_) {
    if (tailLen_ != 32) return fail_(Error::EmbeddedHashMismatch);
    uint8_t bodyDigest[32];
    bodyHash_.final(bodyDigest);
    if (!Sha256::constantTimeEquals(bodyDigest, tailBuf_)) {
      return fail_(Error::EmbeddedHashMismatch);
    }
  }

  uint8_t actualDigest[32];
  fullHash_.final(actualDigest);
  if (!Sha256::constantTimeEquals(actualDigest, expectedDigest_)) {
    return fail_(Error::HashMismatch);
  }

  if (requireSignature_ || hasSignature_) {
    if (!hasSignature_ || signatureBytes_.empty()) {
      return fail_(Error::SignatureRequired);
    }
    if (publicKeyPem_.empty() || !sigVerifier_) {
      return fail_(Error::PublicKeyRequired);
    }
    const bool sigOk = sigVerifier_(
        publicKeyPem_.c_str(),
        actualDigest,
        reinterpret_cast<const uint8_t*>(signatureBytes_.data()),
        signatureBytes_.size());
    if (!sigOk) {
      return fail_(Error::SignatureInvalid);
    }
  }

  if (!writer_->commit()) {
    return fail_(Error::WriterCommitFailed);
  }
  active_ = false;
  committed_ = true;
  writer_ = nullptr;
  return Error::Ok;
}

}  // namespace ota
