#include "ota_release.h"

#if defined(MRBIT_ENABLE_SIGNED_OTA) && MRBIT_ENABLE_SIGNED_OTA
#include <Arduino.h>
#include <esp_efuse.h>
#include <esp_http_client.h>
#include <esp_ota_ops.h>
#include <esp_secure_boot.h>
#include <esp_task_wdt.h>
#include <mbedtls/md.h>
#include <mbedtls/pk.h>
#include <nvs.h>
#include <psa/crypto.h>
#include <sdkconfig.h>

#include "ota_plan.h"
#include "ota_trust.h"  // Operator-supplied fixed URLs and public certificate/key only.

#if !CONFIG_SECURE_BOOT || !CONFIG_BOOTLOADER_APP_ANTI_ROLLBACK || !CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE
#error "MRBIT OTA requires secure boot, app rollback and hardware anti-rollback"
#endif

namespace {
// Deliberately separate from provisioning NVS. Every read opens a fresh handle.
struct FloorStore {
  bool read(uint32_t& value) {
    nvs_handle_t handle;
    if (nvs_open("mrbit-ota", NVS_READONLY, &handle) != ESP_OK) return false;
    const auto rc = nvs_get_u32(handle, "floor", &value);
    nvs_close(handle);
    return rc == ESP_OK;
  }
  bool reserve(uint32_t value) {
    nvs_handle_t handle;
    if (nvs_open("mrbit-ota", NVS_READWRITE, &handle) != ESP_OK) return false;
    const bool ok = nvs_set_u32(handle, "floor", value) == ESP_OK && nvs_commit(handle) == ESP_OK;
    nvs_close(handle);
    return ok;
  }
};

struct Download {
  esp_http_client_handle_t handle = nullptr;
  int64_t length = -1;
  uint32_t started = millis();
  ~Download() { if (handle) esp_http_client_cleanup(handle); }
  bool open(const char* url, size_t max) {
    if (!url || std::strncmp(url, "https://", 8) != 0) return false;
    esp_http_client_config_t cfg{};
    cfg.url = url;
    cfg.cert_pem = kOtaServerCaPem;
    cfg.transport_type = HTTP_TRANSPORT_OVER_SSL;
    cfg.timeout_ms = 4000;
    cfg.disable_auto_redirect = true;
    cfg.skip_cert_common_name_check = false;
    if (!cfg.cert_pem || !*cfg.cert_pem) return false;
    handle = esp_http_client_init(&cfg);
    if (!handle) return false;
    esp_task_wdt_reset();
    if (esp_http_client_open(handle, 0) != ESP_OK) return false;
    esp_task_wdt_reset();
    length = esp_http_client_fetch_headers(handle);
    return esp_http_client_get_status_code(handle) == 200 && !esp_http_client_is_chunked_response(handle) &&
           length > 0 && static_cast<uint64_t>(length) <= max;
  }
  bool read(uint8_t* out, size_t count) {
    size_t used = 0;
    while (used < count) {
      if (uint32_t(millis() - started) >= 120000) return false;
      esp_task_wdt_reset();
      const int n = esp_http_client_read(handle, reinterpret_cast<char*>(out + used), count - used);
      if (n <= 0) return false;
      used += static_cast<size_t>(n);
    }
    return true;
  }
  bool complete() const { return esp_http_client_is_complete_data_received(handle); }
};

const mbedtls_md_info_t* sha256() { return mbedtls_md_info_from_type(MBEDTLS_MD_SHA256); }

bool verifyManifest(const uint8_t* manifest, size_t len, const uint8_t* sig, size_t sigLen) {
  uint8_t digest[32];
  if (psa_crypto_init() != PSA_SUCCESS || !sha256() ||
      mbedtls_md(sha256(), manifest, len, digest) != 0) return false;
  mbedtls_pk_context key;
  mbedtls_pk_init(&key);
  const bool ok = mbedtls_pk_parse_public_key(&key, reinterpret_cast<const uint8_t*>(kOtaSigningPublicKeyPem),
      std::strlen(kOtaSigningPublicKeyPem) + 1) == 0 && mbedtls_pk_get_bitlen(&key) >= 256 &&
      mbedtls_pk_verify_ext(MBEDTLS_PK_SIGALG_ECDSA, &key, MBEDTLS_MD_SHA256,
                            digest, sizeof(digest), sig, sigLen) == 0;
  mbedtls_pk_free(&key);
  return ok;
}

bool stageImage(const kaizen::OtaPlan& plan, const esp_partition_t* partition) {
  if (!partition || plan.size > partition->size || !esp_efuse_check_secure_version(plan.version)) return false;
  Download image;
  if (!image.open(kOtaImageUrl, plan.size) || image.length != plan.size) return false;
  mbedtls_md_context_t hash;
  mbedtls_md_init(&hash);
  esp_ota_handle_t ota = 0;
  bool ok = sha256() && mbedtls_md_setup(&hash, sha256(), 0) == 0 && mbedtls_md_starts(&hash) == 0;
  const bool begun = ok && esp_ota_begin(partition, OTA_WITH_SEQUENTIAL_WRITES, &ota) == ESP_OK;
  ok = begun;
  uint8_t bytes[1024];
  for (size_t remaining = plan.size; ok && remaining;) {
    const size_t n = remaining < sizeof(bytes) ? remaining : sizeof(bytes);
    ok = image.read(bytes, n) && mbedtls_md_update(&hash, bytes, n) == 0 &&
         esp_ota_write(ota, bytes, n) == ESP_OK;
    remaining -= n;
  }
  uint8_t digest[32];
  ok = ok && image.complete() && mbedtls_md_finish(&hash, digest) == 0 &&
       std::memcmp(digest, plan.digest.data(), sizeof(digest)) == 0;
  mbedtls_md_free(&hash);
  if (!ok) {
    if (begun) esp_ota_abort(ota);
    return false;
  }
  esp_app_desc_t desc{};
  return esp_ota_end(ota) == ESP_OK && esp_ota_get_partition_description(partition, &desc) == ESP_OK &&
         desc.secure_version == plan.version;
}
}  // namespace

bool applySignedOtaRelease() {
  if (!esp_secure_boot_enabled()) return false;
  const auto* running = esp_ota_get_running_partition();
  const auto* target = esp_ota_get_next_update_partition(nullptr);
  esp_app_desc_t desc{};
  if (!running || !target || running == target || esp_ota_get_partition_description(running, &desc) != ESP_OK) return false;
  uint8_t manifest[kaizen::kOtaPlanBytes], sig[144];
  {
    Download stream;
    if (!stream.open(kOtaManifestUrl, sizeof(manifest)) || stream.length != static_cast<int64_t>(sizeof(manifest)) ||
        !stream.read(manifest, sizeof(manifest)) || !stream.complete()) return false;
  }
  size_t sigLen = 0;
  {
    Download stream;
    if (!stream.open(kOtaSignatureUrl, sizeof(sig))) return false;
    sigLen = static_cast<size_t>(stream.length);
    if (!stream.read(sig, sigLen) || !stream.complete()) return false;
  }
  FloorStore store;
  return kaizen::applyOtaPlan(manifest, sizeof(manifest), desc.secure_version, store,
      [&](const uint8_t* data, size_t size) { return verifyManifest(data, size, sig, sigLen); },
      [&](const kaizen::OtaPlan& plan) { return stageImage(plan, target); },
      [&](const kaizen::OtaPlan&) { return esp_ota_set_boot_partition(target) == ESP_OK; });
}

bool confirmSignedOtaBoot(bool selfTestOk) {
  const auto* running = esp_ota_get_running_partition();
  if (!running || !esp_secure_boot_enabled()) return false;
  esp_ota_img_states_t state;
  if (esp_ota_get_state_partition(running, &state) != ESP_OK) return false;
  if (state == ESP_OTA_IMG_VALID) return true;
  if (state != ESP_OTA_IMG_PENDING_VERIFY) return false;
  FloorStore store;
  uint32_t floor = 0;
  esp_app_desc_t desc{};
  if (!selfTestOk || !store.read(floor) || !floor ||
      esp_ota_get_partition_description(running, &desc) != ESP_OK || floor != desc.secure_version) {
    esp_ota_mark_app_invalid_rollback_and_reboot();
    return false;
  }
  return esp_ota_mark_app_valid_cancel_rollback() == ESP_OK;
}
#endif
