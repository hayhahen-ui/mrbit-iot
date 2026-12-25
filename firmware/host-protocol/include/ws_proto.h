#pragma once
#include <stddef.h>
#include <stdint.h>

/* WebSocket client (RFC6455) — phần thuần C, test trên host, không phụ thuộc mạng.
 * Khung ra của client luôn được mask (RFC6455 §5.1). Khung vào từ server bị mask -> lỗi (server MUST NOT mask). */

#define WS_OP_CONT   0x0
#define WS_OP_TEXT   0x1
#define WS_OP_BINARY 0x2
#define WS_OP_CLOSE  0x8
#define WS_OP_PING   0x9
#define WS_OP_PONG   0xA

#define WS_OK                 0
#define WS_ERR_TOO_LARGE     -1
#define WS_ERR_PROTOCOL      -2
#define WS_ERR_MASKED_SERVER -3
#define WS_ERR_BAD_CONTROL   -4
#define WS_ERR_BUFFER        -5

#define WS_GUID "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

void ws_sha1(const uint8_t *data, size_t len, uint8_t out[20]);
size_t ws_base64(const uint8_t *in, size_t len, char *out, size_t cap);

/* Tính Sec-WebSocket-Accept từ Sec-WebSocket-Key (base64). Trả 1 nếu tính được. */
int ws_accept_key(const char *sec_key_b64, char out[32]);

/* Dựng HTTP Upgrade request (CRLF). Trả độ dài, hoặc 0 nếu vượt cap / thiếu tham số.
 * header Authorization: Bearer <token> chỉ gửi nếu token khác NULL/rỗng. */
size_t ws_build_handshake(char *buf, size_t cap, const char *host, const char *path,
                          const char *token, const char *device_id, const char *sec_key_b64);

/* Kiểm tra phản hồi HTTP 101 + Sec-WebSocket-Accept khớp key. 1 = hợp lệ.
 * -1 không có 101, -2 thiếu accept, -3 accept sai. */
int ws_check_handshake_response(const char *resp, const char *sec_key_b64);

/* Mã hoá một khung client (masked). Trả tổng byte đã ghi, 0 nếu vượt cap. */
size_t ws_encode_frame(uint8_t opcode, const uint8_t *payload, size_t len,
                       const uint8_t mask[4], uint8_t *out, size_t cap);

typedef struct {
  void *ctx;
  void (*on_text)(void *ctx, const char *data, size_t len);
  void (*on_binary)(void *ctx, const uint8_t *data, size_t len);
  void (*on_ping)(void *ctx, const uint8_t *data, size_t len);
  void (*on_pong)(void *ctx, const uint8_t *data, size_t len);
  void (*on_close)(void *ctx, int code);
} ws_callbacks_t;

enum { WS_ST_HDR0 = 0, WS_ST_HDR1, WS_ST_EXT, WS_ST_PAYLOAD };

typedef struct {
  ws_callbacks_t cb;
  uint8_t *work;      /* bộ đệm ghép mảnh / payload */
  size_t work_cap;
  uint8_t st;
  uint8_t fin;
  uint8_t opcode;
  uint8_t masked;
  uint8_t ctrl;
  uint8_t ext[8];
  int ext_have;
  int ext_need;
  uint64_t payload_len;
  uint64_t payload_pos;
  size_t msg_len;     /* độ dài thông điệp đang ghép trong work */
  uint8_t msg_opcode; /* opcode của thông điệp (TEXT/BINARY) */
  int in_msg;
} ws_parser_t;

void ws_parser_init(ws_parser_t *p, uint8_t *work, size_t work_cap, const ws_callbacks_t *cb);

/* Nạp từng byte/khối dữ liệu nhận từ socket. Trả số byte tiêu thụ (== len) hoặc mã lỗi âm (< WS_OK). */
int ws_parser_feed(ws_parser_t *p, const uint8_t *data, size_t len);
