#pragma once
#include <Arduino.h>
#include <NetworkClientSecure.h>
#include <string>
#include "config.h"
#include "protocol.h"
#include "ws_frame.h"
#include "heartbeat.h"
#include "stream_guard.h"
#include "link_policy.h"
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
  bool connected() const { return link_.connected(); }
  bool ready() const { return link_.ready(); }
  bool markHelloAcked(unsigned long nowMs, bool receipts) {
    receipts_ = receipts;
    if (!link_.acknowledge()) return false;
    backoff_.onHelloAck(nowMs);
    return true;
  }
  unsigned long currentBackoffMs() const { return backoff_.currentMs; }
  void beginStream(const std::string& id, uint32_t now) {
    if (ready()) {
      stream_.start(id, now, receipts_);
    }
  }
  void waitingReply(uint32_t now) { stream_.waiting(now); }
  void validReply(uint32_t now, bool playing) {
    if (ready()) stream_.reply(now, playing);
  }
  void endStream() { stream_.clear(); }
  bool sendHello(proto::VoiceTurn& turn);
  bool sendText(const char* data, size_t len);
  bool sendBinaryChunk(const uint8_t* data, size_t len);
  bool popText(std::string& out);
  size_t popBinary(uint8_t* dst, size_t cap);
  size_t binaryPending() const { return binCount_; }
  void discardBinary();
  void closeNow(const char* reason, wsproto::Failure failure = wsproto::Failure::Retryable);

 private:
  static constexpr size_t kBinBufBytes = wsframe::kMaxBinaryPayload;
  static constexpr size_t kTextQueueCap = 16;

  bool parseUrl_(const char* url);
  bool openConnection_(unsigned long now);
  void readSocket_(unsigned long now);
  void handlePayload_(uint8_t op, const uint8_t* p, size_t n);
  bool finishFrame_(unsigned long now);
  bool sendFrame_(uint8_t op, const uint8_t* p, size_t n);
  bool writeAll_(const std::string& bytes);
  void logFunnel_() const;
  void resetQueues_();
  size_t binSpace_() const;
  size_t binPush_(const uint8_t* p, size_t n);
  size_t binPop_(uint8_t* dst, size_t n);

  NetworkClientSecure tls_;
  bool configured_ = false;
  String caPem_, deviceId_, token_, host_, path_, cookie_;
  uint16_t port_ = 443;
  wsproto::Link link_;
  wsproto::Failure upgradeFailure_ = wsproto::Failure::Retryable;
  wsframe::ServerFrameParser parser_;
  std::string textBuf_;
  uint8_t curOpcode_ = 0;
  uint8_t pingBuf_[125] = {0};
  size_t pingLen_ = 0;
  wsproto::TextQueue<kTextQueueCap, 65536> textQ_;
  uint8_t binBuf_[kBinBufBytes] = {0};
  size_t binHead_ = 0, binTail_ = 0, binCount_ = 0;
  wsproto::StreamGuard stream_;
  std::string bootId_;
  bool receipts_ = false;
  wsproto::IncomingPcm<cfg::kFrameBytes> incoming_;
  wsproto::Heartbeat heartbeat_;
  wsproto::ReconnectBackoff backoff_;
};
