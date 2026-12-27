#pragma once
#include <array>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include "kaizen_policy.h"

namespace kaizen {
// Wire format, exactly 44 bytes: "MRO1" | secure_version BE32 | size BE32 | SHA256.
struct OtaPlan {
  uint32_t version = 0, size = 0;
  std::array<uint8_t, 32> digest{};
};
constexpr size_t kOtaPlanBytes = 44;
constexpr uint32_t kOtaMaxBytes = 0x640000;
inline bool parseOtaPlan(const uint8_t* data, size_t size, OtaPlan& plan) {
  plan = {};
  if (!data || size != kOtaPlanBytes || std::memcmp(data, "MRO1", 4)) return false;
  auto be32 = [](const uint8_t* p) {
    return uint32_t(p[0]) << 24 | uint32_t(p[1]) << 16 | uint32_t(p[2]) << 8 | uint32_t(p[3]);
  };
  const uint32_t version = be32(data + 4), length = be32(data + 8);
  if (!version || version > 32 || !length || length > kOtaMaxBytes) return false;
  plan.version = version;
  plan.size = length;
  std::memcpy(plan.digest.data(), data + 12, plan.digest.size());
  return true;
}

// Stage must verify size, streamed digest and image metadata without changing
// the boot partition. Only the finalize callback is allowed to select it.
template<class Store, class Verify, class Stage, class Finalize>
bool applyOtaPlan(const uint8_t* manifest, size_t size, uint32_t running, Store& store,
                  Verify verify, Stage stage, Finalize finalize) {
  OtaPlan plan;
  uint32_t floor = 0;
  if (!parseOtaPlan(manifest, size, plan) || !verify(manifest, size) || !running ||
      !store.read(floor) || !floor || plan.version <= running || plan.version <= floor ||
      !stage(plan)) return false;
  return reserveAndReadBack(store, running, plan.version) && finalize(plan);
}
}  // namespace kaizen
