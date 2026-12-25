#include "harness.h"
#include "ws_proto.h"

#include <string.h>

static char g_text[4096];
static size_t g_text_len;
static uint8_t g_bin[8192];
static size_t g_bin_len;
static int g_pings, g_pongs, g_closes, g_close_code;

static void on_text(void *ctx, const char *d, size_t n) {
  (void)ctx;
  g_text_len = n;
  memcpy(g_text, d, n);
  g_text[n] = '\0';
}
static void on_binary(void *ctx, const uint8_t *d, size_t n) {
  (void)ctx;
  g_bin_len = n;
  memcpy(g_bin, d, n);
}
static void on_ping(void *ctx, const uint8_t *d, size_t n) {
  (void)ctx;
  (void)d;
  (void)n;
  g_pings++;
}
static void on_pong(void *ctx, const uint8_t *d, size_t n) {
  (void)ctx;
  (void)d;
  (void)n;
  g_pongs++;
}
static void on_close(void *ctx, int code) {
  (void)ctx;
  g_closes++;
  g_close_code = code;
}

static const uint8_t SERVER_KEY[] = "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=";
static const char CLIENT_KEY[] = "dGhlIHNhbXBsZSBub25jZQ==";

int main(void) {
  /* SHA-1 vector RFC 3174: "abc" */
  uint8_t d[20];
  ws_sha1((const uint8_t *)"abc", 3, d);
  const uint8_t abc[20] = {0xa9, 0x99, 0x3e, 0x36, 0x47, 0x06, 0x81, 0x6a, 0xba, 0x3e,
                           0x25, 0x71, 0x78, 0x50, 0xc2, 0x6c, 0x9c, 0xd0, 0xd8, 0x9d};
  CHECK(memcmp(d, abc, 20) == 0);

  char b64[64];
  ws_base64((const uint8_t *)"f", 1, b64, sizeof(b64));
  CHECK_STR(b64, "Zg==");
  ws_base64((const uint8_t *)"foobar", 6, b64, sizeof(b64));
  CHECK_STR(b64, "Zm9vYmFy");

  /* Sec-WebSocket-Accept theo RFC 6455 §1.3 */
  char accept[32];
  CHECK(ws_accept_key(CLIENT_KEY, accept) == 1);
  CHECK_STR(accept, (const char *)SERVER_KEY);

  /* Handshake request */
  char req[512];
  size_t n = ws_build_handshake(req, sizeof(req), "mrbit-iot.onrender.com", "/ws/audio", "tok-abc", "esp32-1",
                                CLIENT_KEY);
  CHECK(n > 0 && n == strlen(req));
  CHECK(strstr(req, "GET /ws/audio HTTP/1.1\r\n") == req);
  CHECK(strstr(req, "Host: mrbit-iot.onrender.com\r\n") != NULL);
  CHECK(strstr(req, "Upgrade: websocket\r\n") != NULL);
  CHECK(strstr(req, "Connection: Upgrade\r\n") != NULL);
  CHECK(strstr(req, "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n") != NULL);
  CHECK(strstr(req, "Sec-WebSocket-Version: 13\r\n") != NULL);
  CHECK(strstr(req, "Authorization: Bearer tok-abc\r\n") != NULL);
  CHECK(strstr(req, "X-Device-Id: esp32-1\r\n") != NULL);
  CHECK(strstr(req, "\r\n\r\n") != NULL);
  CHECK(ws_build_handshake(req, sizeof(req), "h", "/p", "", "", CLIENT_KEY) > 0);
  CHECK(strstr(req, "Authorization") == NULL);
  CHECK(strstr(req, "X-Device-Id") == NULL);
  CHECK(ws_build_handshake(req, 20, "h", "/p", "t", "d", CLIENT_KEY) == 0);

  /* Handshake response */
  const char *good =
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
      "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n";
  CHECK(ws_check_handshake_response(good, CLIENT_KEY) == 1);
  CHECK(ws_check_handshake_response("HTTP/1.1 400 Bad Request\r\n\r\n", CLIENT_KEY) == -1);
  CHECK(ws_check_handshake_response("HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: wrong\r\n\r\n",
                                    CLIENT_KEY) == -3);
  CHECK(ws_check_handshake_response("HTTP/1.1 101 Switching Protocols\r\n\r\n", CLIENT_KEY) == -2);

  /* Encode frame: ví dụ RFC 6455 §5.7 "Hello" với mask 37fa213d */
  uint8_t mask[4] = {0x37, 0xfa, 0x21, 0x3d};
  uint8_t out[256];
  const uint8_t hello[] = "Hello";
  size_t fl = ws_encode_frame(WS_OP_TEXT, hello, 5, mask, out, sizeof(out));
  const uint8_t expect_hello[] = {0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58};
  CHECK(fl == sizeof(expect_hello));
  CHECK(memcmp(out, expect_hello, sizeof(expect_hello)) == 0);
  CHECK(ws_encode_frame(WS_OP_TEXT, hello, 5, mask, out, 4) == 0);

  /* Encode 126-length */
  uint8_t big[200];
  for (int i = 0; i < 200; i++) big[i] = (uint8_t)i;
  size_t bl = ws_encode_frame(WS_OP_BINARY, big, 200, mask, out, sizeof(out));
  CHECK(bl == 2 + 2 + 4 + 200);
  CHECK(out[0] == 0x82);
  CHECK(out[1] == (0x80 | 126));
  CHECK(out[2] == 0 && out[3] == 200);
  CHECK((out[8 + 7] ^ mask[7 & 3]) == 7);

  /* Encode >65535 (header 10 byte); cap nhỏ -> 0, không tràn */
  static uint8_t outbig[70020];
  size_t huge = ws_encode_frame(WS_OP_BINARY, NULL, 70000, mask, outbig, sizeof(outbig));
  CHECK(huge == 10 + 4 + 70000);
  CHECK(outbig[0] == 0x82 && outbig[1] == (0x80 | 127));
  CHECK(outbig[2] == 0 && outbig[3] == 0 && outbig[4] == 0 && outbig[5] == 0 && outbig[6] == 0 &&
        outbig[7] == 0x01 && outbig[8] == 0x11 && outbig[9] == 0x70);
  CHECK(ws_encode_frame(WS_OP_BINARY, NULL, 70000, mask, out, sizeof(out)) == 0);

  /* Parser: ghép khung server không mask, nạp từng byte */
  ws_parser_t p;
  uint8_t work[4096];
  ws_callbacks_t cb = {NULL, on_text, on_binary, on_ping, on_pong, on_close};
  ws_parser_init(&p, work, sizeof(work), &cb);
  uint8_t srv_text[] = {0x81, 0x05, 'h', 'e', 'l', 'l', 'o'};
  g_text_len = 0;
  CHECK(ws_parser_feed(&p, srv_text, 1) == 1);
  CHECK(g_text_len == 0);
  CHECK(ws_parser_feed(&p, srv_text + 1, sizeof(srv_text) - 1) == (int)(sizeof(srv_text) - 1));
  CHECK_STR(g_text, "hello");

  /* Binary 200 byte, 2-byte length, chia nhỏ 7 byte/lần */
  uint8_t frame[512];
  frame[0] = 0x82;
  frame[1] = 126;
  frame[2] = 0;
  frame[3] = 200;
  for (int i = 0; i < 200; i++) frame[4 + i] = (uint8_t)(255 - i);
  g_bin_len = 0;
  for (size_t off = 0; off < 204; off += 7) {
    size_t chunk = (204 - off < 7) ? 204 - off : 7;
    CHECK(ws_parser_feed(&p, frame + off, chunk) == (int)chunk);
  }
  CHECK(g_bin_len == 200);
  CHECK(g_bin[0] == 255 && g_bin[199] == 56);

  /* Fragmented text: "Hel" + "lo" (CONT, FIN) */
  uint8_t frag1[] = {0x01, 0x03, 'H', 'e', 'l'};
  uint8_t frag2[] = {0x80, 0x02, 'l', 'o'};
  g_text_len = 0;
  CHECK(ws_parser_feed(&p, frag1, sizeof(frag1)) == (int)sizeof(frag1));
  CHECK(g_text_len == 0);
  CHECK(ws_parser_feed(&p, frag2, sizeof(frag2)) == (int)sizeof(frag2));
  CHECK_STR(g_text, "Hello");

  /* Ping -> callback (main gửi pong), Pong -> callback */
  uint8_t ping[] = {0x89, 0x02, 'h', 'i'};
  uint8_t pong[] = {0x8A, 0x02, 'o', 'k'};
  g_pings = g_pongs = 0;
  CHECK(ws_parser_feed(&p, ping, sizeof(ping)) == (int)sizeof(ping));
  CHECK(ws_parser_feed(&p, pong, sizeof(pong)) == (int)sizeof(pong));
  CHECK(g_pings == 1 && g_pongs == 1);

  /* Close với mã 1000 */
  uint8_t closef[] = {0x88, 0x02, 0x03, 0xE8};
  g_closes = 0;
  CHECK(ws_parser_feed(&p, closef, sizeof(closef)) < 0);
  CHECK(g_closes == 1 && g_close_code == 1000);

  /* Khung server bị mask -> từ chối (RFC 6455 §5.1) */
  ws_parser_init(&p, work, sizeof(work), &cb);
  uint8_t masked[] = {0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58};
  CHECK(ws_parser_feed(&p, masked, sizeof(masked)) == WS_ERR_MASKED_SERVER);

  /* Payload lớn hơn work -> WS_ERR_TOO_LARGE */
  ws_parser_init(&p, work, 16, &cb);
  uint8_t toolarge[] = {0x82, 0x20}; /* 32 byte */
  CHECK(ws_parser_feed(&p, toolarge, sizeof(toolarge)) == WS_ERR_TOO_LARGE);

  /* Control frame bị phân mảnh / quá 125 byte -> lỗi */
  ws_parser_init(&p, work, sizeof(work), &cb);
  uint8_t badping[] = {0x09, 0x00}; /* ping FIN=0 */
  CHECK(ws_parser_feed(&p, badping, sizeof(badping)) == WS_ERR_BAD_CONTROL);

  /* RSV bits -> lỗi giao thức */
  ws_parser_init(&p, work, sizeof(work), &cb);
  uint8_t rsv[] = {0xC1, 0x00};
  CHECK(ws_parser_feed(&p, rsv, sizeof(rsv)) == WS_ERR_PROTOCOL);

  /* CONT khi chưa có thông điệp -> lỗi */
  ws_parser_init(&p, work, sizeof(work), &cb);
  uint8_t stray[] = {0x80, 0x01, 'x'};
  CHECK(ws_parser_feed(&p, stray, sizeof(stray)) == WS_ERR_PROTOCOL);

  return harness_summary("test_ws_proto");
}
