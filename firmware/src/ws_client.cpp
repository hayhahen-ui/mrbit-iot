#include "ws_client.h"

#include <WiFi.h>
#include <esp_random.h>
#include <esp_task_wdt.h>

#include <cstring>

#ifdef MRBIT_ALLOW_INSECURE
#error "Tat xac thuc TLS bi cam (AGENTS.md): dung CA ghim qua setCACert."
#endif

namespace {

bool hasCtrlOrSpace(const String& s) {
  for (size_t i = 0; i < s.length(); ++i) {
    const uint8_t c = static_cast<uint8_t>(s[i]);
    if (c <= 0x20 || c >= 0x7F) return true;
  }
  return false;
}

bool hasNonPrintableAscii(const char* s) {
  if (!s) return true;
  for (size_t i = 0; s[i] != '\0'; ++i) {
    const uint8_t c = static_cast<uint8_t>(s[i]);
    if (c <= 0x20 || c >= 0x7F) return true;
  }
  return false;
}

String trimCopy(const String& s) {
  int b = 0, e = static_cast<int>(s.length()) - 1;
  while (b <= e && (s[b] == ' ' || s[b] == '\t' || s[b] == '\r' || s[b] == '\n')) ++b;
  while (e >= b && (s[e] == ' ' || s[e] == '\t' || s[e] == '\r' || s[e] == '\n')) --e;
  return s.substring(b, e + 1);
}

bool startsWithIgnoreCase(const String& s, const char* prefix) {
  const size_t n = strlen(prefix);
  if (s.length() < n) return false;
  for (size_t i = 0; i < n; ++i) {
    char a = s[i], b = prefix[i];
    if (a >= 'A' && a <= 'Z') a = a - 'A' + 'a';
    if (b >= 'A' && b <= 'Z') b = b - 'A' + 'a';
    if (a != b) return false;
  }
  return true;
}

}  // namespace

size_t WssClient::binSpace_() const { return kBinBufBytes - binCount_; }

size_t WssClient::binPush_(const uint8_t* p, size_t n) {
  size_t w = n < binSpace_() ? n : binSpace_();
  for (size_t i = 0; i < w; ++i) {
    binBuf_[binHead_ & (kBinBufBytes - 1)] = p[i];
    binHead_ = (binHead_ + 1) & (kBinBufBytes - 1);
  }
  binCount_ += w;
  return w;
}

size_t WssClient::binPop_(uint8_t* dst, size_t n) {
  size_t w = n < binCount_ ? n : binCount_;
  for (size_t i = 0; i < w; ++i) {
    dst[i] = binBuf_[binTail_ & (kBinBufBytes - 1)];
    binTail_ = (binTail_ + 1) & (kBinBufBytes - 1);
  }
  binCount_ -= w;
  return w;
}

void WssClient::discardBinary() {
  binHead_ = binTail_ = binCount_ = 0;
}

void WssClient::resetQueues_() {
  for (size_t i = 0; i < kTextQueueCap; ++i) textQ_[i].clear();
  textHead_ = textTail_ = textCount_ = 0;
  binHead_ = binTail_ = binCount_ = 0;
}

bool WssClient::parseUrl_(const char* url) {
  if (!url) return false;
  const String u(url);
  if (!u.startsWith("wss://")) return false;  // chi nhan WSS, tu choi ws:// khong ma hoa
  const String rest = u.substring(6);
  const int slash = rest.indexOf('/');
  const String hostPort = slash < 0 ? rest : rest.substring(0, slash);
  path_ = slash < 0 ? String("/") : rest.substring(slash);
  if (hostPort.length() == 0 || hostPort.length() > 128) return false;
  if (hasCtrlOrSpace(hostPort) || hostPort.indexOf('@') >= 0) return false;
  if (path_.length() == 0 || path_.length() > 128) return false;
  if (hasCtrlOrSpace(path_) || path_.indexOf('?') >= 0 || path_.indexOf('#') >= 0) return false;
  port_ = 443;
  const int colon = hostPort.indexOf(':');
  if (colon >= 0) {
    host_ = hostPort.substring(0, colon);
    const String ps = hostPort.substring(colon + 1);
    if (ps.length() == 0 || ps.length() > 5) return false;
    const long p = ps.toInt();
    if (p <= 0 || p > 65535) return false;
    port_ = static_cast<uint16_t>(p);
  } else {
    host_ = hostPort;
  }
  return host_.length() > 0;
}

bool WssClient::configure(const char* url, const char* caPem, const char* deviceId, const char* token) {
  configured_ = false;
  if (!parseUrl_(url)) {
    Serial.println("[wss] cfg: URL phai wss://host[:port]/path (khong query)");
    return false;
  }
  if (!caPem || !strstr(caPem, "BEGIN CERTIFICATE") || !strstr(caPem, "END CERTIFICATE")) {
    Serial.println("[wss] cfg: thieu CA PEM hop le (khong tat xac thuc)");
    return false;
  }
  if (strlen(caPem) > 8192) {
    Serial.println("[wss] cfg: CA PEM qua lon");
    return false;
  }
  if (!deviceId || !deviceId[0] || strcmp(deviceId, "CHANGE_ME") == 0) {
    Serial.println("[wss] cfg: DEVICE_ID chua cau hinh");
    return false;
  }
  if (!token || strlen(token) < 8 || strcmp(token, "CHANGE_ME") == 0) {
    Serial.println("[wss] cfg: DEVICE_TOKEN chua cau hinh");
    return false;
  }
  if (hasNonPrintableAscii(deviceId) || hasNonPrintableAscii(token)) {
    Serial.println("[wss] cfg: ky tu dieu khien/la trong header");
    return false;
  }
  caPem_ = caPem;
  deviceId_ = deviceId;
  token_ = token;
  backoff_.init(cfg::kWsRetryBaseMs, cfg::kWsRetryMaxMs, cfg::kWsStableSessionMs);
  configured_ = true;
  return true;
}

bool WssClient::writeAll_(const std::string& bytes) {
  size_t off = 0;
  while (off < bytes.size()) {
    const size_t n = tls_.write(reinterpret_cast<const uint8_t*>(bytes.data()) + off, bytes.size() - off);
    if (n == 0) return false;
    off += n;
  }
  return true;
}

bool WssClient::sendFrame_(uint8_t op, const uint8_t* p, size_t n) {
  if (state_ != kOpen) return false;
  const std::string frame = wsframe::encodeClientFrame(op, p, n, esp_random());
  if (!writeAll_(frame)) {
    closeNow("write_failed");
    return false;
  }
  return true;
}

bool WssClient::sendText(const char* data, size_t len) {
  if (!data || len == 0 || len > wsframe::kMaxTextPayload) return false;
  return sendFrame_(wsframe::kText, reinterpret_cast<const uint8_t*>(data), len);
}

bool WssClient::sendBinaryChunk(const uint8_t* data, size_t len) {
  if (!data || len == 0) return false;
  return sendFrame_(wsframe::kBinary, data, len);
}

void WssClient::pushText_(const std::string& s) {
  if (textCount_ >= kTextQueueCap) {
    textTail_ = (textTail_ + 1) % kTextQueueCap;
    --textCount_;
  }
  textQ_[textHead_] = s;
  textHead_ = (textHead_ + 1) % kTextQueueCap;
  ++textCount_;
}

bool WssClient::popText(std::string& out) {
  if (textCount_ == 0) return false;
  out = textQ_[textTail_];
  textQ_[textTail_].clear();
  textTail_ = (textTail_ + 1) % kTextQueueCap;
  --textCount_;
  return true;
}

size_t WssClient::popBinary(uint8_t* dst, size_t cap) { return binPop_(dst, cap); }

bool WssClient::openConnection_(unsigned long now) {
  esp_task_wdt_reset();
  tls_.stop();
  tls_.setCACert(caPem_.c_str());
  // Luu y: NetworkClientSecure::setHandshakeTimeout nhan GIAY (seconds),
  // trong khi connect() va setTimeout() nhan mili-giay (ms).
  // Moi chang < 6s va reset WDT giua cac chang de khong reboot loop khi Render cold-start.
  tls_.setHandshakeTimeout(cfg::kWsHandshakeTimeoutSec);
  tls_.setTimeout(cfg::kWsIoTimeoutMs);
  const int connected =
      tls_.connect(host_.c_str(), port_, static_cast<int32_t>(cfg::kWsConnectTimeoutMs));
  esp_task_wdt_reset();
  if (connected != 1) {
    Serial.printf("[wss] TLS connect fail host=%s port=%u (next backoff=%lums)\n",
                  host_.c_str(), port_, backoff_.currentMs * 2 > cfg::kWsRetryMaxMs
                                            ? cfg::kWsRetryMaxMs
                                            : backoff_.currentMs * 2);
    tls_.stop();
    return false;
  }

  uint8_t rawKey[16];
  esp_fill_random(rawKey, sizeof(rawKey));
  const std::string key = wsframe::base64Encode(rawKey, sizeof(rawKey));

  String req;
  req.reserve(512);
  req += "GET " + path_ + " HTTP/1.1\r\n";
  req += "Host: " + host_;
  if (port_ != 443) req += ":" + String(port_);
  req += "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n";
  req += "Sec-WebSocket-Key: " + String(key.c_str()) + "\r\n";
  req += "Sec-WebSocket-Version: 13\r\n";
  req += "User-Agent: mrbit-firmware/6.0\r\n";
  req += "Device-Id: " + deviceId_ + "\r\n";
  req += "X-Device-Id: " + deviceId_ + "\r\n";
  req += "Authorization: Bearer " + token_ + "\r\n";
  if (cookie_.length()) req += "Cookie: " + cookie_ + "\r\n";
  req += "\r\n";

  const std::string reqStr(req.c_str(), req.length());
  if (!writeAll_(reqStr)) {
    esp_task_wdt_reset();
    tls_.stop();
    return false;
  }
  esp_task_wdt_reset();

  const unsigned long deadline = millis() + cfg::kWsUpgradeTimeoutMs;
  String resp;
  resp.reserve(1024);
  while (millis() < deadline && resp.length() < 2048) {
    esp_task_wdt_reset();
    if (tls_.available() > 0) {
      const int c = tls_.read();
      if (c < 0) break;
      resp += static_cast<char>(c);
      if (resp.endsWith("\r\n\r\n")) break;
    } else if (!tls_.connected()) {
      break;
    } else {
      delay(2);
    }
  }
  esp_task_wdt_reset();

  if (!resp.endsWith("\r\n\r\n")) {
    Serial.println("[wss] handshake: khong nhan du header (Render cold-start?)");
    tls_.stop();
    return false;
  }
  const int lineEnd = resp.indexOf("\r\n");
  const String statusLine = lineEnd > 0 ? resp.substring(0, lineEnd) : resp;
  if (statusLine.indexOf(" 101 ") < 0) {
    Serial.printf("[wss] handshake: bi tu choi (%s)\n", statusLine.c_str());
    tls_.stop();
    return false;
  }
  const std::string expectedAccept = wsframe::acceptKey(key);
  bool acceptOk = false;
  int pos = lineEnd + 2;
  while (pos > 0 && pos < static_cast<int>(resp.length())) {
    int next = resp.indexOf("\r\n", pos);
    if (next < 0) next = resp.length();
    const String line = resp.substring(pos, next);
    pos = next + 2;
    if (startsWithIgnoreCase(line, "sec-websocket-accept:")) {
      const String val = trimCopy(line.substring(21));
      acceptOk = (std::string(val.c_str()) == expectedAccept);
    } else if (startsWithIgnoreCase(line, "set-cookie:")) {
      const int sp = line.indexOf("session=");
      if (sp >= 0) {
        int end = line.indexOf(';', sp);
        if (end < 0) end = line.indexOf('\r', sp);
        if (end < 0) end = line.length();
        cookie_ = line.substring(sp, end);
        if (cookie_.length() > 256) cookie_ = "";
      }
    }
  }
  if (!acceptOk) {
    Serial.println("[wss] handshake: Sec-WebSocket-Accept khong khop");
    tls_.stop();
    return false;
  }
  parser_.reset();
  textBuf_.clear();
  curOpcode_ = 0;
  pingLen_ = 0;
  resetQueues_();
  state_ = kOpen;
  lastServerMs_ = now;
  lastPingMs_ = now;
  // Chi danh dau da mo TCP/WS; backoff_ chi reset sau khi hello ok + on dinh >= kWsStableSessionMs.
  backoff_.onConnected(now);
  esp_task_wdt_reset();
  Serial.printf("[wss] connected %s:%u%s (TLS CA pin)\n", host_.c_str(), port_, path_.c_str());
  return true;
}

void WssClient::handlePayload_(uint8_t op, const uint8_t* p, size_t n, unsigned long now) {
  lastServerMs_ = now;
  if (op == wsframe::kText) {
    if (textBuf_.size() + n <= wsframe::kMaxTextPayload) {
      textBuf_.append(reinterpret_cast<const char*>(p), n);
    }
  } else if (op == wsframe::kBinary) {
    binPush_(p, n);  // caller da dam bao con cho (backpressure)
  } else if (op == wsframe::kPing) {
    if (pingLen_ + n <= sizeof(pingBuf_)) {
      memcpy(pingBuf_ + pingLen_, p, n);
      pingLen_ += n;
    }
  }
}

bool WssClient::finishFrame_(unsigned long now) {
  const uint8_t op = parser_.opcode();
  bool keepOpen = true;
  if (op == wsframe::kText) {
    pushText_(textBuf_);
    textBuf_.clear();
  } else if (op == wsframe::kPing) {
    sendFrame_(wsframe::kPong, pingBuf_, pingLen_);
    pingLen_ = 0;
  } else if (op == wsframe::kClose) {
    sendFrame_(wsframe::kClose, nullptr, 0);
    keepOpen = false;
  }
  parser_.reset();
  curOpcode_ = 0;
  lastServerMs_ = now;
  if (!keepOpen) closeNow("server_close");
  return keepOpen;
}

void WssClient::readSocket_(unsigned long now) {
  uint8_t tmp[512];
  int budget = 2048;
  while (budget > 0 && state_ == kOpen) {
    if (parser_.error()) {
      Serial.printf("[wss] protocol error: %s\n", parser_.errorText());
      closeNow("ws_protocol");
      return;
    }
    if (parser_.headerReady()) {
      const uint8_t op = parser_.opcode();
      if (parser_.payloadRemaining() == 0) {
        if (!finishFrame_(now)) return;
        continue;
      }
      const int avail = tls_.available();
      if (avail <= 0) break;
      size_t want = static_cast<size_t>(avail);
      if (want > sizeof(tmp)) want = sizeof(tmp);
      if (want > static_cast<size_t>(budget)) want = static_cast<size_t>(budget);
      if (want > parser_.payloadRemaining()) want = static_cast<size_t>(parser_.payloadRemaining());
      if (op == wsframe::kBinary) {
        const size_t space = binSpace_();
        if (space == 0) break;  // backpressure: de TCP giu du lieu, khong mat byte
        if (want > space) want = space;
      }
      const int got = tls_.read(tmp, want);
      if (got <= 0) break;
      handlePayload_(op, tmp, static_cast<size_t>(got), now);
      parser_.consumePayload(static_cast<uint64_t>(got));
      budget -= got;
      if (parser_.payloadRemaining() == 0) {
        if (!finishFrame_(now)) return;
      }
    } else {
      const int avail = tls_.available();
      if (avail <= 0) break;
      size_t want = parser_.headerWanted();
      if (want == 0) want = 1;
      if (want > static_cast<size_t>(avail)) want = static_cast<size_t>(avail);
      if (want > sizeof(tmp)) want = sizeof(tmp);
      const int got = tls_.read(tmp, want);
      if (got <= 0) break;
      const size_t used = parser_.feed(tmp, static_cast<size_t>(got));
      if (parser_.error()) {
        const char* err = parser_.errorText();
        const bool tooLarge = std::strcmp(err, "frame_too_large") == 0 || std::strcmp(err, "text_too_large") == 0;
        Serial.printf("[wss] protocol error: %s\n", err);
        closeNow(tooLarge ? err : "ws_protocol");
        return;
      }
      if (used != static_cast<size_t>(got)) {
        closeNow("ws_header");
        return;
      }
      budget -= got;
      if (parser_.headerReady()) {
        curOpcode_ = parser_.opcode();
        if (curOpcode_ == wsframe::kText) {
          if (parser_.payloadRemaining() > wsframe::kMaxTextPayload) {
            closeNow("text_too_large");
            return;
          }
          textBuf_.clear();
        } else if (curOpcode_ == wsframe::kBinary) {
          if (parser_.payloadRemaining() > wsframe::kMaxBinaryPayload) {
            closeNow("frame_too_large");
            return;
          }
        } else if (curOpcode_ == wsframe::kPing) {
          pingLen_ = 0;
        }
        if (parser_.payloadRemaining() == 0) {
          if (!finishFrame_(now)) return;
        }
      }
    }
  }
}

void WssClient::tick(unsigned long now, bool allowConnect) {
  if (state_ == kOpen) {
    if (!tls_.connected() && tls_.available() <= 0) {
      Serial.println("[wss] ket noi bi dong");
      closeNow("tls_closed");
      return;
    }
    readSocket_(now);
    if (state_ != kOpen) return;
    backoff_.tickOpen(now);
    if (now - lastPingMs_ >= cfg::kPingIntervalMs) {
      lastPingMs_ = now;
      if (!sendFrame_(wsframe::kPing, nullptr, 0)) return;
    }
    if (now - lastServerMs_ > cfg::kWsTimeoutMs + cfg::kPingIntervalMs) {
      Serial.println("[wss] server im qua lau");
      closeNow("server_silent");
    }
    return;
  }
  if (!configured_ || !allowConnect) return;
  if (!backoff_.canAttempt(now)) return;
  backoff_.onAttemptStart(now);
  if (!openConnection_(now)) {
    backoff_.onConnectFail();
  }
}

void WssClient::closeNow(const char* reason) {
  const bool wasOpen = (state_ == kOpen);
  state_ = kIdle;
  if (wasOpen && tls_.connected()) {
    const bool tooLarge =
        reason && (std::strcmp(reason, "frame_too_large") == 0 || std::strcmp(reason, "text_too_large") == 0);
    if (tooLarge) {
      const uint8_t code1009[2] = {0x03, 0xF1};  // 1009 Message Too Big
      const std::string closeFrame = wsframe::encodeClientFrame(wsframe::kClose, code1009, 2, esp_random());
      writeAll_(closeFrame);
    } else {
      const std::string closeFrame = wsframe::encodeClientFrame(wsframe::kClose, nullptr, 0, esp_random());
      writeAll_(closeFrame);
    }
  }
  tls_.stop();
  if (wasOpen) {
    backoff_.onDisconnect(millis());
    Serial.printf("[wss] closed: %s (backoff=%lums)\n", reason ? reason : "", backoff_.currentMs);
  }
  parser_.reset();
  textBuf_.clear();
  pingLen_ = 0;
  curOpcode_ = 0;
  resetQueues_();
}
