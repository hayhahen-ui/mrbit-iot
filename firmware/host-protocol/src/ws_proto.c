#include "ws_proto.h"

#include <string.h>

/* ---------------- SHA-1 (RFC 3174) ---------------- */
typedef struct {
  uint32_t h[5];
  uint64_t total;
  uint8_t buf[64];
  size_t used;
} sha1_ctx_t;

static uint32_t rol32(uint32_t v, int n) {
  return (v << n) | (v >> (32 - n));
}

static void sha1_block(sha1_ctx_t *c, const uint8_t b[64]) {
  uint32_t w[80];
  for (int i = 0; i < 16; i++) {
    w[i] = ((uint32_t)b[i * 4] << 24) | ((uint32_t)b[i * 4 + 1] << 16) |
           ((uint32_t)b[i * 4 + 2] << 8) | (uint32_t)b[i * 4 + 3];
  }
  for (int i = 16; i < 80; i++) {
    w[i] = rol32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
  }
  uint32_t a = c->h[0], bb = c->h[1], cc = c->h[2], d = c->h[3], e = c->h[4];
  for (int i = 0; i < 80; i++) {
    uint32_t f, k;
    if (i < 20) {
      f = (bb & cc) | ((~bb) & d);
      k = 0x5A827999u;
    } else if (i < 40) {
      f = bb ^ cc ^ d;
      k = 0x6ED9EBA1u;
    } else if (i < 60) {
      f = (bb & cc) | (bb & d) | (cc & d);
      k = 0x8F1BBCDCu;
    } else {
      f = bb ^ cc ^ d;
      k = 0xCA62C1D6u;
    }
    uint32_t t = rol32(a, 5) + f + e + k + w[i];
    e = d;
    d = cc;
    cc = rol32(bb, 30);
    bb = a;
    a = t;
  }
  c->h[0] += a;
  c->h[1] += bb;
  c->h[2] += cc;
  c->h[3] += d;
  c->h[4] += e;
}

void ws_sha1(const uint8_t *data, size_t len, uint8_t out[20]) {
  sha1_ctx_t c;
  c.h[0] = 0x67452301u;
  c.h[1] = 0xEFCDAB89u;
  c.h[2] = 0x98BADCFEu;
  c.h[3] = 0x10325476u;
  c.h[4] = 0xC3D2E1F0u;
  c.total = 0;
  c.used = 0;
  for (size_t i = 0; i < len; i++) {
    c.buf[c.used++] = data[i];
    c.total++;
    if (c.used == 64) {
      sha1_block(&c, c.buf);
      c.used = 0;
    }
  }
  uint64_t bits = c.total * 8;
  c.buf[c.used++] = 0x80;
  if (c.used > 56) {
    while (c.used < 64) c.buf[c.used++] = 0;
    sha1_block(&c, c.buf);
    c.used = 0;
  }
  while (c.used < 56) c.buf[c.used++] = 0;
  for (int i = 7; i >= 0; i--) c.buf[c.used++] = (uint8_t)(bits >> (i * 8));
  sha1_block(&c, c.buf);
  for (int i = 0; i < 5; i++) {
    out[i * 4] = (uint8_t)(c.h[i] >> 24);
    out[i * 4 + 1] = (uint8_t)(c.h[i] >> 16);
    out[i * 4 + 2] = (uint8_t)(c.h[i] >> 8);
    out[i * 4 + 3] = (uint8_t)(c.h[i]);
  }
}

/* ---------------- Base64 ---------------- */
size_t ws_base64(const uint8_t *in, size_t len, char *out, size_t cap) {
  static const char tbl[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  size_t o = 0;
  size_t need = 4 * ((len + 2) / 3);
  for (size_t i = 0; i < len; i += 3) {
    uint32_t v = (uint32_t)in[i] << 16;
    if (i + 1 < len) v |= (uint32_t)in[i + 1] << 8;
    if (i + 2 < len) v |= (uint32_t)in[i + 2];
    char quad[4];
    quad[0] = tbl[(v >> 18) & 63];
    quad[1] = tbl[(v >> 12) & 63];
    quad[2] = (i + 1 < len) ? tbl[(v >> 6) & 63] : '=';
    quad[3] = (i + 2 < len) ? tbl[v & 63] : '=';
    for (int k = 0; k < 4; k++) {
      if (o + 1 < cap) out[o++] = quad[k];
    }
  }
  if (cap > 0) out[o < cap ? o : cap - 1] = '\0';
  return need;
}

int ws_accept_key(const char *sec_key_b64, char out[32]) {
  if (!sec_key_b64 || !*sec_key_b64) return 0;
  char tmp[128];
  int n = 0;
  for (const char *s = sec_key_b64; *s && n < (int)sizeof(tmp) - 1; s++) tmp[n++] = *s;
  for (const char *g = WS_GUID; *g && n < (int)sizeof(tmp) - 1; g++) tmp[n++] = *g;
  uint8_t digest[20];
  ws_sha1((const uint8_t *)tmp, (size_t)n, digest);
  char b64[32];
  ws_base64(digest, 20, b64, sizeof(b64));
  if (strlen(b64) >= 32) return 0;
  strcpy(out, b64);
  return 1;
}

/* ---------------- Handshake ---------------- */
static size_t append_str(char *buf, size_t cap, size_t pos, const char *s) {
  while (*s) {
    if (pos + 1 < cap) buf[pos] = *s;
    pos++;
    s++;
  }
  return pos;
}

static int ci_prefix(const char *s, const char *prefix) {
  while (*prefix) {
    char a = *s++, b = *prefix++;
    if (a >= 'A' && a <= 'Z') a = (char)(a - 'A' + 'a');
    if (b >= 'A' && b <= 'Z') b = (char)(b - 'A' + 'a');
    if (a != b) return 0;
  }
  return 1;
}

size_t ws_build_handshake(char *buf, size_t cap, const char *host, const char *path,
                          const char *token, const char *device_id, const char *sec_key_b64) {
  if (!buf || cap == 0 || !host || !path || !sec_key_b64) return 0;
  size_t p = 0;
  p = append_str(buf, cap, p, "GET ");
  p = append_str(buf, cap, p, path);
  p = append_str(buf, cap, p, " HTTP/1.1\r\nHost: ");
  p = append_str(buf, cap, p, host);
  p = append_str(buf, cap, p, "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ");
  p = append_str(buf, cap, p, sec_key_b64);
  p = append_str(buf, cap, p, "\r\nSec-WebSocket-Version: 13\r\n");
  if (token && *token) {
    p = append_str(buf, cap, p, "Authorization: Bearer ");
    p = append_str(buf, cap, p, token);
    p = append_str(buf, cap, p, "\r\n");
  }
  if (device_id && *device_id) {
    p = append_str(buf, cap, p, "X-Device-Id: ");
    p = append_str(buf, cap, p, device_id);
    p = append_str(buf, cap, p, "\r\n");
  }
  p = append_str(buf, cap, p, "\r\n");
  if (p >= cap) return 0;
  buf[p] = '\0';
  return p;
}

int ws_check_handshake_response(const char *resp, const char *sec_key_b64) {
  if (!resp || !sec_key_b64) return -1;
  const char *line_end = strstr(resp, "\r\n");
  size_t line_len = line_end ? (size_t)(line_end - resp) : strlen(resp);
  /* "HTTP/1.1 101" */
  if (line_len < 12 || !ci_prefix(resp, "HTTP/1.1 101")) return -1;
  char expect[32];
  if (!ws_accept_key(sec_key_b64, expect)) return -2;
  const char *p = line_end ? line_end + 2 : resp + line_len;
  while (*p) {
    const char *eol = strstr(p, "\r\n");
    if (!eol || eol == p) break;
    if (ci_prefix(p, "sec-websocket-accept:")) {
      const char *v = p + strlen("sec-websocket-accept:");
      while (*v == ' ' || *v == '\t') v++;
      size_t vlen = (size_t)(eol - v);
      while (vlen > 0 && (v[vlen - 1] == ' ' || v[vlen - 1] == '\t')) vlen--;
      if (vlen != strlen(expect) || memcmp(v, expect, vlen) != 0) return -3;
      return 1;
    }
    p = eol + 2;
  }
  return -2;
}

/* ---------------- Frames ---------------- */
size_t ws_encode_frame(uint8_t opcode, const uint8_t *payload, size_t len,
                       const uint8_t mask[4], uint8_t *out, size_t cap) {
  size_t hdr = 2;
  if (len >= 126 && len <= 0xFFFF) hdr += 2;
  else if (len > 0xFFFF) hdr += 8;
  if (!out || !mask) return 0;
  if (hdr + 4 + len > cap) return 0;
  out[0] = (uint8_t)(0x80 | (opcode & 0x0F));
  size_t p = 2;
  if (len < 126) {
    out[1] = (uint8_t)(0x80 | len);
  } else if (len <= 0xFFFF) {
    out[1] = (uint8_t)(0x80 | 126);
    out[2] = (uint8_t)(len >> 8);
    out[3] = (uint8_t)(len & 0xFF);
    p = 4;
  } else {
    out[1] = (uint8_t)(0x80 | 127);
    for (int i = 0; i < 8; i++) out[2 + i] = (uint8_t)(((uint64_t)len) >> (56 - i * 8));
    p = 10;
  }
  out[p++] = mask[0];
  out[p++] = mask[1];
  out[p++] = mask[2];
  out[p++] = mask[3];
  for (size_t i = 0; i < len; i++) out[p + i] = payload ? (uint8_t)(payload[i] ^ mask[i & 3]) : (uint8_t)(mask[i & 3]);
  return p + len;
}

void ws_parser_init(ws_parser_t *p, uint8_t *work, size_t work_cap, const ws_callbacks_t *cb) {
  memset(p, 0, sizeof(*p));
  if (cb) p->cb = *cb;
  p->work = work;
  p->work_cap = work_cap;
}

static int emit_message(ws_parser_t *p) {
  int op = p->msg_opcode;
  size_t len = p->msg_len;
  p->in_msg = 0;
  p->msg_len = 0;
  if (op == WS_OP_TEXT) {
    if (p->cb.on_text) p->cb.on_text(p->cb.ctx, (const char *)p->work, len);
  } else if (op == WS_OP_BINARY) {
    if (p->cb.on_binary) p->cb.on_binary(p->cb.ctx, p->work, len);
  }
  return WS_OK;
}

static int on_control(ws_parser_t *p) {
  size_t len = (size_t)p->payload_len;
  if (p->opcode == WS_OP_PING) {
    if (p->cb.on_ping) p->cb.on_ping(p->cb.ctx, p->work, len);
  } else if (p->opcode == WS_OP_PONG) {
    if (p->cb.on_pong) p->cb.on_pong(p->cb.ctx, p->work, len);
  } else if (p->opcode == WS_OP_CLOSE) {
    int code = 0;
    if (len >= 2) code = ((int)p->work[0] << 8) | p->work[1];
    if (p->cb.on_close) p->cb.on_close(p->cb.ctx, code);
    return WS_ERR_PROTOCOL;
  }
  return WS_OK;
}

static int start_payload(ws_parser_t *p) {
  /* Gọi khi đã biết payload_len; kiểm tra giới hạn và chuyển trạng thái. */
  p->payload_pos = 0;
  if (p->ctrl) {
    if (p->payload_len > 125) return WS_ERR_BAD_CONTROL;
    if (p->payload_len > p->work_cap) return WS_ERR_TOO_LARGE;
  } else if (p->opcode == WS_OP_CONT) {
    if (p->payload_len > p->work_cap - p->msg_len) return WS_ERR_TOO_LARGE;
  } else {
    if (p->payload_len > p->work_cap) return WS_ERR_TOO_LARGE;
    p->in_msg = 1;
    p->msg_len = 0;
  }
  if (p->payload_len == 0) {
    p->st = WS_ST_HDR0;
    if (p->ctrl) return on_control(p);
    return p->fin ? emit_message(p) : WS_OK;
  }
  p->st = WS_ST_PAYLOAD;
  return WS_OK;
}

int ws_parser_feed(ws_parser_t *p, const uint8_t *data, size_t len) {
  for (size_t i = 0; i < len; i++) {
    uint8_t b = data[i];
    if (p->st == WS_ST_HDR0) {
      if (b & 0x70) return WS_ERR_PROTOCOL; /* RSV không thương lượng extension */
      p->fin = (b & 0x80) ? 1 : 0;
      p->opcode = b & 0x0F;
      p->ctrl = (p->opcode & 0x08) ? 1 : 0;
      if (!(p->opcode == WS_OP_CONT || p->opcode == WS_OP_TEXT || p->opcode == WS_OP_BINARY ||
            p->opcode == WS_OP_CLOSE || p->opcode == WS_OP_PING || p->opcode == WS_OP_PONG)) {
        return WS_ERR_PROTOCOL;
      }
      p->st = WS_ST_HDR1;
      continue;
    }
    if (p->st == WS_ST_HDR1) {
      p->masked = (b & 0x80) ? 1 : 0;
      if (p->masked) return WS_ERR_MASKED_SERVER;
      uint64_t l7 = b & 0x7F;
      if (p->ctrl && (!p->fin || l7 > 125)) return WS_ERR_BAD_CONTROL;
      if (p->opcode == WS_OP_CONT) {
        if (!p->in_msg) return WS_ERR_PROTOCOL;
      } else if (p->opcode == WS_OP_TEXT || p->opcode == WS_OP_BINARY) {
        if (p->in_msg) return WS_ERR_PROTOCOL;
        p->msg_opcode = p->opcode;
      }
      if (l7 == 126 || l7 == 127) {
        p->ext_need = (l7 == 126) ? 2 : 8;
        p->ext_have = 0;
        p->st = WS_ST_EXT;
        continue;
      }
      p->payload_len = l7;
      int rc = start_payload(p);
      if (rc != WS_OK) return rc;
      continue;
    }
    if (p->st == WS_ST_EXT) {
      p->ext[p->ext_have++] = b;
      if (p->ext_have < p->ext_need) continue;
      uint64_t v = 0;
      for (int k = 0; k < p->ext_need; k++) v = (v << 8) | p->ext[k];
      p->payload_len = v;
      if (p->ctrl && p->payload_len > 125) return WS_ERR_BAD_CONTROL;
      int rc = start_payload(p);
      if (rc != WS_OK) return rc;
      continue;
    }
    /* WS_ST_PAYLOAD */
    size_t target = p->ctrl ? (size_t)p->payload_pos : p->msg_len;
    if (target >= p->work_cap) return WS_ERR_TOO_LARGE;
    p->work[target] = b;
    p->payload_pos++;
    if (p->ctrl) {
      if (p->payload_pos == p->payload_len) {
        p->st = WS_ST_HDR0;
        int rc = on_control(p);
        if (rc != WS_OK) return rc;
      }
      continue;
    }
    p->msg_len++;
    if (p->payload_pos == p->payload_len) {
      p->st = WS_ST_HDR0;
      if (p->fin) {
        int rc = emit_message(p);
        if (rc != WS_OK) return rc;
      }
    }
  }
  return (int)len;
}
