#pragma once
#include <cstddef>
#include <cstdint>
#include <string>

// OTA an toan cho ESP32-S3 16MB (host-testable + Arduino ESP32):
// - Bat buoc tai qua HTTPS (https://) voi CA PEM ghim (cam http://, ws://, userinfo, setInsecure).
// - Kiem chung SHA-256 (FIPS 180-4) + footer SHA-256 noi tai anh ESP32-S3 + chu ky so (neu co khoa cong khai)
//   TRUOC khi commit phan vung boot (Update.end(true)).
// - Tu choi va abort ngay khi sai giao thuc, pin yeu (power::policyForPercent), sai header ESP32-S3 16MB,
//   vuot tran ota_0/ota_1 (0x640000), sai SHA-256 hoac sai chu ky.
namespace ota {

constexpr size_t kMaxAppBytes = 0x640000;  // 6.25 MiB (ota_0 / ota_1 trong default_16MB.csv)
constexpr uint8_t kEspImageMagic = 0xE9;
constexpr uint16_t kEsp32S3ChipId = 0x0009;
constexpr uint8_t kFlashSize16MbNibble = 0x04;

enum class Error : uint8_t {
  Ok = 0,
  HttpsRequired,
  InvalidUrl,
  MissingCaCert,
  BatteryTooLow,
  InvalidHashFormat,
  InvalidSize,
  SizeOverflow,
  InvalidEspHeader,
  EmbeddedHashMismatch,
  HashMismatch,
  SignatureRequired,
  SignatureInvalid,
  PublicKeyRequired,
  WriterBeginFailed,
  WriterWriteFailed,
  WriterCommitFailed,
  InvalidState
};

const char* errorCode(Error e);

struct HttpsUrl {
  std::string host;
  uint16_t port = 443;
  std::string path;
};

// Chi chap nhan https://host[:port]/path (cam http://, ws://, wss://, userinfo, fragment, control chars).
Error parseHttpsUrl(const char* url, HttpsUrl* out);

// FIPS 180-4 SHA-256 streaming (khong phu thuoc thu vien ngoai).
class Sha256 {
 public:
  Sha256() { reset(); }
  void reset();
  void update(const uint8_t* data, size_t len);
  void final(uint8_t out[32]);
  static std::string toHex(const uint8_t digest[32]);
  static bool parseHex(const char* hex64, uint8_t out[32]);
  static bool constantTimeEquals(const uint8_t a[32], const uint8_t b[32]);

 private:
  void transform_(const uint8_t block[64]);
  uint32_t state_[8] = {};
  uint64_t totalBytes_ = 0;
  uint8_t buf_[64] = {};
  size_t bufLen_ = 0;
};

// Kiem tra header 24-byte cua anh ung dung ESP32-S3 16MB.
Error inspectEsp32S3AppHeader(const uint8_t* header, size_t len, bool* hashAppendedOut = nullptr);

// Callback kiem tra chu ky so tren digest SHA-256 (32 byte) cua anh firmware.
// Tra true neu chu ky hop le voi publicKeyPem.
using SignatureVerifierFn = bool (*)(const char* publicKeyPem,
                                     const uint8_t sha256Digest[32],
                                     const uint8_t* sig,
                                     size_t sigLen);

// Giao dien ghi phan vung OTA staging (inactive slot): chi chuyen boot partition khi commit() duoc goi!
class SlotWriter {
 public:
  virtual ~SlotWriter() = default;
  virtual bool begin(size_t expectedBytes) = 0;
  virtual bool write(const uint8_t* data, size_t len) = 0;
  virtual bool commit() = 0;
  virtual void abort() = 0;
};

struct Manifest {
  const char* url = nullptr;              // Bat buoc https://...
  const char* caPem = nullptr;            // Bat buoc PEM chung chi CA
  const char* expectedSha256 = nullptr;   // Bat buoc 64 hex chars
  size_t expectedSize = 0;                // 33 .. kMaxAppBytes
  const uint8_t* signature = nullptr;     // Tuy chon hoac bat buoc khi requireSignature / publicKeyPem != null
  size_t signatureLen = 0;
  const char* publicKeyPem = nullptr;     // Khoa cong khai PEM de verify signature
  bool requireSignature = false;
  int batteryPercent = 100;               // Tich hop power::policyForPercent
};

class InstallSession {
 public:
  Error begin(const Manifest& manifest, SlotWriter* writer, SignatureVerifierFn sigVerifier = nullptr);
  Error writeChunk(const uint8_t* data, size_t len);
  Error verifyAndCommit();
  void abort();
  bool committed() const { return committed_; }
  size_t bytesWritten() const { return written_; }

 private:
  Error fail_(Error err);

  SlotWriter* writer_ = nullptr;
  SignatureVerifierFn sigVerifier_ = nullptr;
  uint8_t expectedDigest_[32] = {};
  size_t expectedSize_ = 0;
  size_t written_ = 0;
  std::string publicKeyPem_;
  std::string signatureBytes_;
  bool hasSignature_ = false;
  bool requireSignature_ = false;

  Sha256 fullHash_;
  Sha256 bodyHash_;  // Bam phan than truoc 32-byte footer ESP32-S3 (khi hash_appended == 1)
  uint8_t headerBuf_[32] = {};
  size_t headerLen_ = 0;
  bool headerChecked_ = false;
  bool hashAppended_ = false;
  uint8_t tailBuf_[32] = {};
  size_t tailLen_ = 0;

  bool active_ = false;
  bool committed_ = false;
};

}  // namespace ota
