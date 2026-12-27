#pragma once
#include <cstdint>
#include <cstring>
#include <string>

namespace ota {
// Increment for each published ES3C28P app. Also present in the signed descriptor.
#define MRBIT_RELEASE_NUMBER 60005
#define MRBIT_STRINGIFY_(n) #n
#define MRBIT_STRINGIFY(n) MRBIT_STRINGIFY_(n)
constexpr uint32_t kRunningVersion = MRBIT_RELEASE_NUMBER;
constexpr char kBuildMarker[] = "MRBIT ES3C28P NVS-ONLY " MRBIT_STRINGIFY(MRBIT_RELEASE_NUMBER);
constexpr char kUrl[] = "https://mrbit-iot.onrender.com/firmware/es3c28p/firmware.bin";
constexpr uint32_t kMaxSize = 0x640000;

// Flash consumes the raw HTTP stream, so require an exact, untransformed body.
inline bool validResponse(int status, int length, uint32_t signedSize,
                          const char* transfer, const char* encoding) {
  return status == 200 && length > 0 && static_cast<uint32_t>(length) == signedSize &&
         !*transfer && (!*encoding || std::strcmp(encoding, "identity") == 0);
}

struct Release {
  uint32_t version = 0;
  uint32_t size = 0;
  uint8_t digest[32] = {};
  uint8_t signature[64] = {};
  std::string message;
};

inline bool decodeHex(const std::string& input, uint8_t* out, size_t size) {
  if (input.size() != 2 * size) return false;
  for (size_t i = 0; i < input.size(); ++i) {
    const char c = input[i];
    if (!(c >= '0' && c <= '9') && !(c >= 'a' && c <= 'f')) return false;
    const int value = c <= '9' ? c - '0' : c - 'a' + 10;
    if (i % 2) out[i / 2] |= value;
    else out[i / 2] = value << 4;
  }
  return true;
}

inline bool number(const std::string& field, uint32_t& out) {
  if (field.empty() || field.front() == '0') return false;
  uint64_t value = 0;
  for (char c : field) {
    if (c < '0' || c > '9') return false;
    value = value * 10 + (c - '0');
    if (value > UINT32_MAX) return false;
  }
  out = static_cast<uint32_t>(value);
  return true;
}

inline bool parse(const std::string& args, Release& release) {
  const auto a = args.find(' ');
  if (a == std::string::npos) return false;
  const auto b = args.find(' ', a + 1);
  if (b == std::string::npos) return false;
  const auto c = args.find(' ', b + 1);
  if (c == std::string::npos || !number(args.substr(0, a), release.version) ||
      !number(args.substr(a + 1, b - a - 1), release.size) ||
      release.size > kMaxSize || !decodeHex(args.substr(b + 1, c - b - 1), release.digest, 32) ||
      !decodeHex(args.substr(c + 1), release.signature, 64)) return false;
  release.message = "MRBIT ES3C28P " + args.substr(0, c);
  return true;
}

// A release signed with the wrong version must not relabel an older image.
// Keep the last partial marker across flash read boundaries.
class ImageVersion {
 public:
  explicit ImageVersion(uint32_t version)
      : marker_("MRBIT ES3C28P NVS-ONLY " + std::to_string(version)) {
    marker_.push_back('\0');
  }

  void feed(const uint8_t* bytes, size_t count) {
    if (found_) return;
    window_.append(reinterpret_cast<const char*>(bytes), count);
    found_ = window_.find(marker_) != std::string::npos;
    if (window_.size() >= marker_.size()) window_.erase(0, window_.size() - marker_.size() + 1);
  }

  bool found() const { return found_; }

 private:
  std::string marker_, window_;
  bool found_ = false;
};

// One serial command at a time. Stage in the inactive slot and verify flash before
// consuming a version. A failed commit burns the reservation, never lowers it.
template<class Device>
bool install(Device& device, const std::string& args) {
  Release release;
  if (!parse(args, release) || release.version <= kRunningVersion ||
      !device.verify(release)) return false;
  const uint32_t floor = device.readFloor();
  if (floor < kRunningVersion || release.version <= floor) return false;
  uint8_t actual[32];
  if (!device.stage(kUrl, release, actual) ||
      std::memcmp(actual, release.digest, sizeof(actual)) != 0) return false;
  if (device.readFloor() != floor || !device.reserve(release.version) ||
      device.readFloor() != release.version) return false;
  return device.activate();
}
}
