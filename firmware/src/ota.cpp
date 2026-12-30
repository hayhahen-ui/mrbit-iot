#ifdef MRBIT_BOARD_ES3C28P
#include <Arduino.h>
#include <HTTPClient.h>
#include <NetworkClientSecure.h>
#include <Preferences.h>
#include <esp_ota_ops.h>
#include <esp_task_wdt.h>
#include <psa/crypto.h>
#include "default_gateway_ca.h"
#include "ota_policy.h"

namespace ota {
namespace {
constexpr auto algorithm = PSA_ALG_ECDSA(PSA_ALG_SHA_256);
struct PublicKey {
  psa_key_id_t id = 0;
  ~PublicKey() { if (id) psa_destroy_key(id); }

  bool load(const uint8_t bytes[65]) {
    if (bytes[0] != 4 || psa_crypto_init() != PSA_SUCCESS) return false;
    psa_key_attributes_t attr = PSA_KEY_ATTRIBUTES_INIT;
    psa_set_key_usage_flags(&attr, PSA_KEY_USAGE_VERIFY_MESSAGE);
    psa_set_key_algorithm(&attr, algorithm);
    psa_set_key_type(&attr, PSA_KEY_TYPE_ECC_PUBLIC_KEY(PSA_ECC_FAMILY_SECP_R1));
    psa_set_key_bits(&attr, 256);
    const bool ok = psa_import_key(&attr, bytes, 65, &id) == PSA_SUCCESS;
    psa_reset_key_attributes(&attr);
    return ok;
  }
};

class Device {
 public:
  Preferences store;
  bool verify(const Release& release) {
    PublicKey key;
    uint8_t raw[65];
    return store.getBytes("pub", raw, sizeof(raw)) == sizeof(raw) && key.load(raw) &&
        psa_verify_message(key.id, algorithm,
            reinterpret_cast<const uint8_t*>(release.message.data()), release.message.size(),
            release.signature, sizeof(release.signature)) == PSA_SUCCESS;
  }

  uint32_t readFloor() {
    // Never validate the reservation through the writer's handle.
    Preferences reader;
    if (!reader.begin("mrbit_ota", true)) return 0;
    const uint32_t floor = reader.getUInt("floor", 0);
    reader.end();
    return floor;
  }
  bool reserve(uint32_t value) { return store.putUInt("floor", value) == sizeof(value); }
  bool activate() { return esp_ota_set_boot_partition(slot_) == ESP_OK; }

  bool stage(const char* url, const Release& release, uint8_t* digest) {
    const size_t size = release.size;
    ImageVersion imageVersion(release.version);
    slot_ = esp_ota_get_next_update_partition(nullptr);
    if (!slot_ || size > slot_->size) return false;
    NetworkClientSecure tls;
    tls.setCACert(cfg::kDefaultPublicRootCaPem);
    tls.setHandshakeTimeout(6);
    HTTPClient http;
    http.setConnectTimeout(6000);
    http.setTimeout(5000);
    http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
    if (!http.begin(tls, url)) return false;
    const char* encodings[] = {"Transfer-Encoding", "Content-Encoding"};
    http.collectHeaders(encodings, 2);
    http.setAcceptEncoding("identity");
    const int statusCode = http.GET();
    if (!validResponse(statusCode, http.getSize(), size,
                       http.header("Transfer-Encoding").c_str(),
                       http.header("Content-Encoding").c_str())) {
      http.end();
      return false;
    }
    esp_ota_handle_t handle;
    esp_task_wdt_reset();
    if (esp_ota_begin(slot_, OTA_WITH_SEQUENTIAL_WRITES, &handle) != ESP_OK) {
      http.end();
      return false;
    }
    uint8_t block[1024];
    auto& stream = http.getStream();
    const uint32_t start = millis();
    for (size_t offset = 0; offset < size;) {
      esp_task_wdt_reset();
      const size_t n = std::min<size_t>(sizeof(block), size - offset);
      if (millis() - start > 120000 || stream.readBytes(block, n) != n ||
          esp_ota_write(handle, block, n) != ESP_OK) {
        esp_ota_abort(handle);
        http.end();
        return false;
      }
      offset += n;
    }
    http.end();
    if (esp_ota_end(handle) != ESP_OK) return false;

    psa_hash_operation_t hash = PSA_HASH_OPERATION_INIT;
    if (psa_hash_setup(&hash, PSA_ALG_SHA_256) != PSA_SUCCESS) return false;
    for (size_t offset = 0; offset < size; offset += sizeof(block)) {
      esp_task_wdt_reset();
      const size_t n = std::min<size_t>(sizeof(block), size - offset);
      if (esp_partition_read(slot_, offset, block, n) != ESP_OK ||
          psa_hash_update(&hash, block, n) != PSA_SUCCESS) {
        psa_hash_abort(&hash);
        return false;
      }
      imageVersion.feed(block, n);
    }
    size_t length = 0;
    const auto status = psa_hash_finish(&hash, digest, 32, &length);
    psa_hash_abort(&hash);
    return status == PSA_SUCCESS && length == 32 && imageVersion.found();
  }

 private:
  const esp_partition_t* slot_ = nullptr;
};
}

// Physical enrollment only. Once the public key exists a serial command cannot replace it.
bool enroll(const std::string& hex) {
  Device device;
  PublicKey key;
  uint8_t raw[65], saved[65];
  if (!decodeHex(hex, raw, sizeof(raw)) || !key.load(raw) ||
      !device.store.begin("mrbit_ota", false) || device.store.isKey("pub")) return false;
  if (!device.store.isKey("floor") && !device.reserve(kRunningVersion)) return false;
  return device.readFloor() == kRunningVersion &&
         device.store.putBytes("pub", raw, sizeof(raw)) == sizeof(raw) &&
         device.store.getBytes("pub", saved, sizeof(saved)) == sizeof(saved) &&
         !memcmp(raw, saved, sizeof(raw));
}

bool update(const std::string& args) {
  Device device;
  return device.store.begin("mrbit_ota", false) && install(device, args);
}
}
#endif
