#pragma once
#include <Arduino.h>
#include <NetworkClientSecure.h>
#include <string>
#include "config.h"
#include "link_probe.h"
#include "kaizen_policy.h"
#include "ws_frame.h"
#include "ws_protocol.h"

// WSS client (RFC6455) tren NetworkClientSecure voi CA ghim (setCACert + hostname verify).
// Khong co duong tat xac thuc chung chi.
// - Feed WDT va chia timeout tung chang (< WDT 15s) trong openConnection_ de khong reboot loop khi Render cold-start.
// - Chi reset backoff reconnect sau khi nhan hello ack va phien on dinh >= kWsStableSessionMs.
class WssClient {
 public:
  // Tra ve false neu cau hinh khong hop le (URL khong phai wss://, thieu CA, token CHANGE_ME...).
  bool configure(const char* url, const char* caPem, const char* deviceId, const char* token);
  bool configured() const { return configured_; }
  // Goi lien tuc. allowConnect=false -> chi doc/keepalive neu dang mo, khong mo moi.
  void tick(unsigned long nowMs, bool allowConnect);
  bool connected() const { return state_ == kOpen; }
  void markHelloAcked(unsigned long nowMs) { backoff_.onHelloAck(nowMs); }
  unsigned long currentBackoffMs() const { return backoff_.currentMs; }
  bool sendText(const char* data, size_t len);
  bool sendBinaryChunk(const uint8_t* data, size_t len);
  bool popText(std::string& out);
  size_t popBinary(uint8_t* dst, size_t cap);
  size_t binaryPending() const { return binCount_; }
  void discardBinary();
  void allowPlaybackBinary(bool allowed) { binaryAllowed_ = allowed; if (!allowed) discardBinary(); }
  void sealPlaybackBinary() { binaryAllowed_ = false; }
  void closeNow(const char* reason);
  unsigned long lastActivityMs() const { return lastServerMs_; }

 private:
  enum ConnState { kIdle, kOpen };
  static constexpr size_t kBinBufBytes = 4096;
  static constexpr size_t kTextQueueCap = 16;

  bool parseUrl_(const char* url);
  bool openConnection_(unsigned long now);
  void readSocket_(unsigned long now);
  void handlePayload_(uint8_t op, const uint8_t* p, size_t n, unsigned long now);
  bool finishFrame_(unsigned long now);
  bool sendFrame_(uint8_t op, const uint8_t* p, size_t n);
  bool writeAll_(const std::string& bytes);
  void resetQueues_();
  size_t binSpace_() const;
  size_t binPush_(const uint8_t* p, size_t n);
  size_t binPop_(uint8_t* dst, size_t n);

  NetworkClientSecure tls_;
  bool configured_ = false;
  bool fatal_ = false;
  bool binaryAllowed_ = false;
  String caPem_, deviceId_, token_, host_, path_, cookie_;
  uint16_t port_ = 443;
  ConnState state_ = kIdle;
  wsframe::ServerFrameParser parser_;
  std::string textBuf_;
  uint8_t curOpcode_ = 0;
  uint8_t pingBuf_[125] = {0};
  size_t pingLen_ = 0;
  kaizen::RejectQueue<std::string, kTextQueueCap> textQ_;
  uint8_t binBuf_[kBinBufBytes] = {0};
  size_t binHead_ = 0, binTail_ = 0, binCount_ = 0;
  unsigned long lastServerMs_ = 0;
  LinkProbe probe_;
  wsproto::ReconnectBackoff backoff_;
};
