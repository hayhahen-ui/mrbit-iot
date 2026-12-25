#pragma once
#include <cstdint>
// Chinh sach pin (EFY power management): pin yeu giam telemetry, hoan OTA, van phat canh bao.
namespace power {
enum class Level : uint8_t { Normal, Low, Critical };
struct Policy { Level level; uint32_t telemetryIntervalMs; bool allowOta; bool dimDisplay; };
constexpr Policy policyForPercent(int percent) {
  if (percent <= 10) return {Level::Critical, 300000, false, true};
  if (percent <= 25) return {Level::Low, 120000, false, true};
  return {Level::Normal, 30000, true, false};
}
constexpr int kBudgetIdleMa = 80, kBudgetRecordingMa = 180, kBudgetPlayingMa = 450, kBudgetPeakMa = 900;
static_assert(policyForPercent(5).level == Level::Critical, "pin nguy cap");
static_assert(policyForPercent(20).allowOta == false, "pin yeu hoan OTA");
static_assert(policyForPercent(80).telemetryIntervalMs == 30000, "binh thuong 30s");
}  // namespace power
