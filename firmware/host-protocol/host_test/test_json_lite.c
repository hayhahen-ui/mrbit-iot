#include "harness.h"
#include "json_lite.h"

int main(void) {
  const char *msg =
      "{\"type\":\"translation\",\"text\":\"Xin ch\\u00e0o\",\"matched\":true,\"provider\":\"river\","
      "\"model\":\"river-pro\",\"quality\":{\"type\":\"nested\",\"score\":9},\"n\":-12}";
  char s[64];
  CHECK(json_get_string(msg, "type", s, sizeof(s)) == 1);
  CHECK_STR(s, "translation");
  CHECK(json_get_string(msg, "text", s, sizeof(s)) == 1);
  CHECK_STR(s, "Xin chào");
  CHECK(json_get_string(msg, "provider", s, sizeof(s)) == 1);
  CHECK_STR(s, "river");
  CHECK(json_get_string(msg, "missing", s, sizeof(s)) == 0);
  CHECK_STR(s, "");
  int b = -1;
  CHECK(json_get_bool(msg, "matched", &b) == 1 && b == 1);
  CHECK(json_get_bool(msg, "missing", &b) == 0);
  long n = 0;
  CHECK(json_get_int(msg, "n", &n) == 1 && n == -12);
  /* Khoá trong object lồng nhau không bị lấy nhầm làm khoá cấp ngoài cùng. */
  CHECK(json_get_int(msg, "score", &n) == 0);

  const char *esc = "{\"a\":\"q\\\"b\\\\c\\nd\\u0041\"}";
  CHECK(json_get_string(esc, "a", s, sizeof(s)) == 1);
  CHECK_STR(s, "q\"b\\c\ndA");

  /* Cắt cụt an toàn, vẫn kết thúc '\0' */
  char tiny[4];
  CHECK(json_get_string(msg, "text", tiny, sizeof(tiny)) == 1);
  CHECK_STR(tiny, "Xin");
  CHECK(json_get_string("{\"a\":\"\\u0041\\u00e9\"}", "a", s, sizeof(s)) == 1);
  CHECK(strcmp(s, "A\xC3\xA9") == 0);
  CHECK(json_get_string("{\"a\":123}", "a", s, sizeof(s)) == 0);
  CHECK(json_get_string("not json", "a", s, sizeof(s)) == 0);
  CHECK(json_get_string("{\"a\":\"unterminated", "a", s, sizeof(s)) == 0);
  CHECK(json_get_string("{\"a\":null}", "a", s, sizeof(s)) == 0);

  char out[32];
  size_t elen = json_escape("a\"b\\c\nd\x01", out, sizeof(out));
  CHECK_STR(out, "a\\\"b\\\\c\\nd\\u0001");
  CHECK(elen == strlen(out));
  CHECK(json_escape("xin chào", out, sizeof(out)) == strlen("xin chào"));
  CHECK_STR(out, "xin chào");
  json_escape("0123456789", out, 4);
  CHECK_STR(out, "012");

  /* Anti strict JSON counterexamples */
  CHECK(json_get_bool("{\"ok\":trueish}", "ok", &b) == 0);
  CHECK(json_get_int("{\"n\":123abc}", "n", &n) == 0);
  CHECK(json_get_int("{\"n\":012}", "n", &n) == 0);
  CHECK(json_get_int("{\"n\":0}", "n", &n) == 1 && n == 0);
  CHECK(json_get_string("{\"type\":\"hello\" GARBAGE", "type", s, sizeof(s)) == 0);
  CHECK(json_get_string("{\"type\":\"hello\",\"type\":\"error\"}", "type", s, sizeof(s)) == 0);
  CHECK(json_get_string("{\"type\":\"hello\",\"\\u0074ype\":\"error\"}", "type", s, sizeof(s)) == 0);
  CHECK(json_get_string("{,\"type\":\"hello\"}", "type", s, sizeof(s)) == 0);
  CHECK(json_get_string("{\"type\":\"hello\",}", "type", s, sizeof(s)) == 0);
  CHECK(json_get_string("{\"a\":[{]},\"type\":\"hello\"}", "type", s, sizeof(s)) == 0);
  CHECK(json_get_string("{\"text\":\"a\\u0000b\"}", "text", s, sizeof(s)) == 0);
  CHECK(json_get_string("{\"text\":\"\\ud800\"}", "text", s, sizeof(s)) == 0);
  CHECK(json_get_string("{\"text\":\"\\ud83d\\ude00\"}", "text", s, sizeof(s)) == 1);
  CHECK(strcmp(s, "\xF0\x9F\x98\x80") == 0);

  return harness_summary("test_json_lite");
}
