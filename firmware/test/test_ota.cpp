#include "ota_policy.h"
#include <cassert>
#include <cstdio>

struct Device {
  uint32_t floor = ota::kRunningVersion;
  bool validSignature = true, validHash = true, downloaded = true;
  bool writeOk = true, staleRead = false, committed = false;
  bool floorChanged = false, activateOk = true;
  int writes = 0, stages = 0;
  bool verify(const ota::Release& release) {
    return validSignature && release.message == "MRBIT ES3C28P " + std::to_string(release.version)
        + " 1024 " + std::string(64, 'a');
  }
  uint32_t readFloor() { return floor > ota::kRunningVersion && staleRead ? floor - 1 : floor; }
  bool reserve(uint32_t n) {
    ++writes;
    if (!writeOk) return false;
    floor = n;
    return true;
  }
  bool stage(const std::string& url, const ota::Release& release, uint8_t* digest) {
    assert(url == "https://mrbit-iot.onrender.com/firmware/es3c28p/firmware.bin" && release.size == 1024);
    ++stages;
    if (floorChanged) ++floor;
    memset(digest, validHash ? 0xaa : 0, 32);
    return downloaded;
  }
  bool activate() { committed = activateOk; return committed; }
};

int main() {
  assert(ota::validResponse(200, 1024, 1024, "", "identity"));
  assert(ota::validResponse(200, 1024, 1024, "", ""));
  assert(!ota::validResponse(302, 1024, 1024, "", ""));
  assert(!ota::validResponse(200, -1, 1024, "", ""));
  assert(!ota::validResponse(200, 1023, 1024, "", ""));
  assert(!ota::validResponse(200, 1024, 1024, "chunked", ""));
  assert(!ota::validResponse(200, 1024, 1024, "", "gzip"));
  const std::string fields = " 1024 " + std::string(64, 'a') + " " + std::string(128, 'b');
  const auto next = ota::kRunningVersion + 1;
  const auto command = std::to_string(next) + fields;
  ota::ImageVersion match(ota::kRunningVersion), wrong(next);
  for (char byte : ota::kBuildMarker) {
    const auto value = static_cast<uint8_t>(byte);
    match.feed(&value, 1);
    wrong.feed(&value, 1);
  }
  assert(match.found() && !wrong.found());
  Device good;
  assert(ota::install(good, command) && good.committed && good.floor == next);
  assert(!ota::install(good, command) && good.writes == 1 && good.stages == 1);
  Device interrupted;
  interrupted.activateOk = false;
  assert(!ota::install(interrupted, command) && interrupted.floor == next);
  assert(!ota::install(interrupted, command) && interrupted.stages == 1);
  Device changed;
  changed.floorChanged = true;
  assert(!ota::install(changed, command) && changed.writes == 0 && !changed.committed);
  Device device;
  for (const auto& bad : {std::to_string(next - 1) + fields, std::to_string(next - 2) + fields,
        "4294967296" + fields, command + "0", command.substr(0, 100), "http://example.com " + command}) {
    assert(!ota::install(device, bad));
  }
  device.validSignature = false;
  assert(!ota::install(device, command) && device.stages == 0);
  device.validSignature = true;
  device.floor = 0;
  assert(!ota::install(device, command) && device.stages == 0);
  device.floor = ota::kRunningVersion;
  device.downloaded = false;
  assert(!ota::install(device, command) && device.writes == 0);
  device.downloaded = true;
  device.validHash = false;
  assert(!ota::install(device, command) && device.writes == 0);
  device.validHash = true;
  device.writeOk = false;
  assert(!ota::install(device, command) && device.writes == 1);
  device.writeOk = true;
  device.staleRead = true;
  assert(!ota::install(device, command) && device.writes == 2 && !device.committed);
  device.staleRead = false;
  assert(!ota::install(device, command) && !device.committed);
  puts("OTA policy OK");
}
