#include "json_lite.h"

#include <errno.h>
#include <stdlib.h>
#include <string.h>

static int is_ws(char c) {
  return c == ' ' || c == '\t' || c == '\r' || c == '\n';
}

static const char *skip_ws(const char *p) {
  while (*p && is_ws(*p)) p++;
  return p;
}

static const char *skip_string(const char *p) {
  if (*p != '"') return NULL;
  p++;
  while (*p) {
    if (*p == '\\') {
      if (!p[1]) return NULL;
      p += 2;
      continue;
    }
    if (*p == '"') return p + 1;
    p++;
  }
  return NULL;
}

static const char *skip_value(const char *p) {
  p = skip_ws(p);
  if (*p == '"') return skip_string(p);
  if (*p == '{' || *p == '[') {
    int depth = 0;
    int in_str = 0;
    while (*p) {
      char c = *p;
      if (in_str) {
        if (c == '\\' && p[1]) {
          p += 2;
          continue;
        }
        if (c == '"') in_str = 0;
      } else if (c == '"') {
        in_str = 1;
      } else if (c == '{' || c == '[') {
        depth++;
      } else if (c == '}' || c == ']') {
        depth--;
        if (depth == 0) return p + 1;
      }
      p++;
    }
    return NULL;
  }
  while (*p && *p != ',' && *p != '}' && *p != ']' && !is_ws(*p)) p++;
  return p;
}

static const char *find_key(const char *json, const char *key, size_t klen) {
  if (!json || !key) return NULL;
  const char *p = skip_ws(json);
  if (*p != '{') return NULL;
  p++;
  for (;;) {
    p = skip_ws(p);
    if (*p == '}') return NULL;
    if (*p != '"') return NULL;
    const char *ks = p + 1;
    const char *ke = skip_string(p);
    if (!ke) return NULL;
    const size_t len = (size_t)((ke - 1) - ks);
    const int match = (len == klen && memcmp(ks, key, klen) == 0);
    p = skip_ws(ke);
    if (*p != ':') return NULL;
    p = skip_ws(p + 1);
    if (match) return p;
    p = skip_value(p);
    if (!p) return NULL;
    p = skip_ws(p);
    if (*p == ',') {
      p++;
      continue;
    }
    return NULL;
  }
}

static int hex_val(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static size_t append_utf8(uint32_t cp, char *out, size_t *o, size_t cap) {
  char tmp[4];
  size_t n = 0;
  if (cp < 0x80) {
    tmp[n++] = (char)cp;
  } else if (cp < 0x800) {
    tmp[n++] = (char)(0xC0 | (cp >> 6));
    tmp[n++] = (char)(0x80 | (cp & 0x3F));
  } else {
    tmp[n++] = (char)(0xE0 | (cp >> 12));
    tmp[n++] = (char)(0x80 | ((cp >> 6) & 0x3F));
    tmp[n++] = (char)(0x80 | (cp & 0x3F));
  }
  for (size_t i = 0; i < n; i++) {
    if (out && *o + 1 < cap) out[(*o)++] = tmp[i];
  }
  return n;
}

static int parse_string(const char *p, char *out, size_t cap) {
  if (*p != '"') return 0;
  p++;
  size_t o = 0;
  while (*p && *p != '"') {
    char c = *p++;
    if (c == '\\') {
      char e = *p;
      if (!e) return 0;
      p++;
      switch (e) {
        case '"': c = '"'; break;
        case '\\': c = '\\'; break;
        case '/': c = '/'; break;
        case 'b': c = '\b'; break;
        case 'f': c = '\f'; break;
        case 'n': c = '\n'; break;
        case 'r': c = '\r'; break;
        case 't': c = '\t'; break;
        case 'u': {
          uint32_t cp = 0;
          for (int i = 0; i < 4; i++) {
            int h = hex_val(p[i]);
            if (h < 0) return 0;
            cp = (cp << 4) | (uint32_t)h;
          }
          p += 4;
          if (cp >= 0xD800 && cp <= 0xDFFF) cp = '?'; /* surrogate chưa xử lý ghép cặp */
          append_utf8(cp, out, &o, cap);
          continue;
        }
        default: return 0;
      }
    }
    if (out && o + 1 < cap) out[o++] = c;
  }
  if (*p != '"') return 0;
  if (out && cap > 0) out[o] = '\0';
  return 1;
}

int json_get_string(const char *json, const char *key, char *out, size_t cap) {
  if (out && cap > 0) out[0] = '\0';
  const char *p = find_key(json, key, strlen(key));
  if (!p || *p != '"') return 0;
  return parse_string(p, out, cap);
}

int json_get_int(const char *json, const char *key, long *out) {
  const char *p = find_key(json, key, strlen(key));
  if (!p) return 0;
  const char *digits = *p == '-' ? p + 1 : p;
  if (*digits < '0' || *digits > '9') return 0;
  char *end = NULL;
  errno = 0;
  const long v = strtol(p, &end, 10);
  if (errno == ERANGE) return 0;
  const char *tail = skip_ws(end);
  if (*tail != '}' && *tail != ',') return 0;
  if (out) *out = v;
  return 1;
}

int json_get_bool(const char *json, const char *key, int *out) {
  const char *p = find_key(json, key, strlen(key));
  if (!p) return 0;
  if (strncmp(p, "true", 4) == 0) {
    if (out) *out = 1;
    return 1;
  }
  if (strncmp(p, "false", 5) == 0) {
    if (out) *out = 0;
    return 1;
  }
  return 0;
}

size_t json_escape(const char *in, char *out, size_t cap) {
  static const char hex[] = "0123456789abcdef";
  size_t o = 0;
  size_t need = 0;
  if (!in) in = "";
  for (const unsigned char *s = (const unsigned char *)in; *s; s++) {
    unsigned char c = *s;
    char tmp[6];
    size_t n = 0;
    if (c == '"' || c == '\\') {
      tmp[0] = '\\';
      tmp[1] = (char)c;
      n = 2;
    } else if (c == '\n') {
      tmp[0] = '\\'; tmp[1] = 'n'; n = 2;
    } else if (c == '\r') {
      tmp[0] = '\\'; tmp[1] = 'r'; n = 2;
    } else if (c == '\t') {
      tmp[0] = '\\'; tmp[1] = 't'; n = 2;
    } else if (c < 0x20) {
      tmp[0] = '\\'; tmp[1] = 'u'; tmp[2] = '0'; tmp[3] = '0';
      tmp[4] = hex[(c >> 4) & 0xF]; tmp[5] = hex[c & 0xF];
      n = 6;
    } else {
      tmp[0] = (char)c;
      n = 1;
    }
    for (size_t i = 0; i < n; i++) {
      if (out && o + 1 < cap) out[o++] = tmp[i];
    }
    need += n;
  }
  if (out && cap > 0) out[o] = '\0';
  return need;
}
