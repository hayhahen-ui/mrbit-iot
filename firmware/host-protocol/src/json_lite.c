#include "json_lite.h"

#include <limits.h>
#include <string.h>

#define JSON_LITE_MAX_DEPTH 10
#define JSON_LITE_MAX_KEYS 64
#define JSON_LITE_MAX_KEY_LEN 64

static int is_ws(char c) {
  return c == ' ' || c == '\t' || c == '\r' || c == '\n';
}

static const char *skip_ws(const char *p) {
  while (*p && is_ws(*p)) p++;
  return p;
}

static int hex_val(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static int read_hex4(const char *p, uint32_t *out) {
  uint32_t v = 0;
  for (int i = 0; i < 4; i++) {
    int h = hex_val(p[i]);
    if (h < 0) return 0;
    v = (v << 4) | (uint32_t)h;
  }
  *out = v;
  return 1;
}

static size_t append_utf8(uint32_t cp, char *out, size_t *o, size_t cap) {
  char tmp[4];
  size_t n = 0;
  if (cp < 0x80) {
    tmp[n++] = (char)cp;
  } else if (cp < 0x800) {
    tmp[n++] = (char)(0xC0 | (cp >> 6));
    tmp[n++] = (char)(0x80 | (cp & 0x3F));
  } else if (cp < 0x10000) {
    tmp[n++] = (char)(0xE0 | (cp >> 12));
    tmp[n++] = (char)(0x80 | ((cp >> 6) & 0x3F));
    tmp[n++] = (char)(0x80 | (cp & 0x3F));
  } else {
    tmp[n++] = (char)(0xF0 | (cp >> 18));
    tmp[n++] = (char)(0x80 | ((cp >> 12) & 0x3F));
    tmp[n++] = (char)(0x80 | ((cp >> 6) & 0x3F));
    tmp[n++] = (char)(0x80 | (cp & 0x3F));
  }
  for (size_t i = 0; i < n; i++) {
    if (out && *o + 1 < cap) out[(*o)++] = tmp[i];
  }
  return n;
}

static const char *parse_string_end(const char *p, char *out, size_t cap, int *truncated) {
  if (truncated) *truncated = 0;
  if (*p != '"') return NULL;
  p++;
  size_t o = 0;
  while (*p && *p != '"') {
    unsigned char uc = (unsigned char)*p++;
    if (uc == '\\') {
      char e = *p;
      if (!e) return NULL;
      p++;
      char c = 0;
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
          if (!read_hex4(p, &cp)) return NULL;
          p += 4;
          if (cp >= 0xD800 && cp <= 0xDBFF) {
            if (p[0] != '\\' || p[1] != 'u') return NULL;
            uint32_t low = 0;
            if (!read_hex4(p + 2, &low) || low < 0xDC00 || low > 0xDFFF) return NULL;
            p += 6;
            cp = 0x10000 + ((cp - 0xD800) << 10) + (low - 0xDC00);
          } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
            return NULL;
          }
          if (cp == 0) return NULL;
          if (out) {
            size_t before = o;
            size_t need = append_utf8(cp, out, &o, cap);
            if (o - before < need && truncated) *truncated = 1;
          }
          continue;
        }
        default: return NULL;
      }
      if (out) {
        if (o + 1 < cap) out[o++] = c;
        else if (truncated) *truncated = 1;
      }
      continue;
    }
    if (uc < 0x20) return NULL;
    if (uc >= 0x80) {
      size_t count = uc < 0xE0 ? 1 : uc < 0xF0 ? 2 : 3;
      if (uc < 0xC2 || uc > 0xF4) return NULL;
      unsigned char s1 = (unsigned char)p[0];
      if (!s1) return NULL;
      if ((uc == 0xE0 && s1 < 0xA0) || (uc == 0xED && s1 > 0x9F) ||
          (uc == 0xF0 && s1 < 0x90) || (uc == 0xF4 && s1 > 0x8F)) return NULL;
      if (out) {
        if (o + 1 < cap) out[o++] = (char)uc;
        else if (truncated) *truncated = 1;
      }
      for (size_t i = 0; i < count; i++) {
        unsigned char cont = (unsigned char)*p;
        if ((cont & 0xC0) != 0x80) return NULL;
        p++;
        if (out) {
          if (o + 1 < cap) out[o++] = (char)cont;
          else if (truncated) *truncated = 1;
        }
      }
      continue;
    }
    if (out) {
      if (o + 1 < cap) out[o++] = (char)uc;
      else if (truncated) *truncated = 1;
    }
  }
  if (*p != '"') return NULL;
  if (out && cap > 0) out[o] = '\0';
  return p + 1;
}

static const char *skip_number(const char *p) {
  if (*p == '-') p++;
  if (*p == '0') {
    p++;
  } else if (*p >= '1' && *p <= '9') {
    while (*p >= '0' && *p <= '9') p++;
  } else {
    return NULL;
  }
  if (*p == '.') {
    p++;
    if (*p < '0' || *p > '9') return NULL;
    while (*p >= '0' && *p <= '9') p++;
  }
  if (*p == 'e' || *p == 'E') {
    p++;
    if (*p == '+' || *p == '-') p++;
    if (*p < '0' || *p > '9') return NULL;
    while (*p >= '0' && *p <= '9') p++;
  }
  return p;
}

static const char *read_value(const char *p, unsigned depth, const char *target, const char **found) {
  if (!p || depth > JSON_LITE_MAX_DEPTH) return NULL;
  if (*p == '"') return parse_string_end(p, NULL, 0, NULL);
  if (*p == '-' || (*p >= '0' && *p <= '9')) return skip_number(p);
  if (strncmp(p, "true", 4) == 0) return p + 4;
  if (strncmp(p, "false", 5) == 0) return p + 5;
  if (strncmp(p, "null", 4) == 0) return p + 4;
  if (*p != '{' && *p != '[') return NULL;

  int is_obj = (*p == '{');
  char close = is_obj ? '}' : ']';
  p = skip_ws(p + 1);
  if (*p == close) return p + 1;

  char seen[JSON_LITE_MAX_KEYS][JSON_LITE_MAX_KEY_LEN];
  size_t seen_count = 0;

  for (;;) {
    int match = 0;
    if (is_obj) {
      if (*p != '"' || seen_count >= JSON_LITE_MAX_KEYS) return NULL;
      int truncated = 0;
      p = parse_string_end(p, seen[seen_count], JSON_LITE_MAX_KEY_LEN, &truncated);
      if (!p || truncated) return NULL;
      for (size_t i = 0; i < seen_count; i++) {
        if (strcmp(seen[i], seen[seen_count]) == 0) return NULL;
      }
      if (depth == 0 && target && strcmp(seen[seen_count], target) == 0) match = 1;
      seen_count++;
      p = skip_ws(p);
      if (*p != ':') return NULL;
      p = skip_ws(p + 1);
    }
    const char *vstart = p;
    p = read_value(p, depth + 1, target, found);
    if (!p) return NULL;
    if (match && found) *found = vstart;
    p = skip_ws(p);
    if (*p == close) return p + 1;
    if (*p != ',') return NULL;
    p = skip_ws(p + 1);
  }
}

static const char *find_key(const char *json, const char *key) {
  if (!json || !key) return NULL;
  const char *p = skip_ws(json);
  if (*p != '{') return NULL;
  const char *found = NULL;
  p = read_value(p, 0, key, &found);
  if (!p || *skip_ws(p) != '\0') return NULL;
  return found;
}

static int is_delim(char c) {
  return c == '\0' || c == ',' || c == '}' || c == ']' || is_ws(c);
}

int json_get_string(const char *json, const char *key, char *out, size_t cap) {
  if (out && cap > 0) out[0] = '\0';
  const char *p = find_key(json, key);
  if (!p || *p != '"') return 0;
  return parse_string_end(p, out, cap, NULL) != NULL;
}

int json_get_int(const char *json, const char *key, long *out) {
  const char *p = find_key(json, key);
  if (!p) return 0;
  int neg = 0;
  if (*p == '-') {
    neg = 1;
    p++;
  }
  if (*p == '0') {
    if (!is_delim(p[1])) return 0;
    if (out) *out = 0;
    return 1;
  }
  if (*p < '1' || *p > '9') return 0;
  unsigned long acc = 0;
  unsigned long limit = neg ? ((unsigned long)LONG_MAX + 1UL) : (unsigned long)LONG_MAX;
  while (*p >= '0' && *p <= '9') {
    unsigned d = (unsigned)(*p - '0');
    if (acc > (limit - d) / 10UL) return 0;
    acc = acc * 10UL + d;
    p++;
  }
  if (!is_delim(*p)) return 0;
  if (out) {
    if (neg) {
      *out = acc == (unsigned long)LONG_MAX + 1UL ? LONG_MIN : -(long)acc;
    } else {
      *out = (long)acc;
    }
  }
  return 1;
}

int json_get_bool(const char *json, const char *key, int *out) {
  const char *p = find_key(json, key);
  if (!p) return 0;
  if (strncmp(p, "true", 4) == 0 && is_delim(p[4])) {
    if (out) *out = 1;
    return 1;
  }
  if (strncmp(p, "false", 5) == 0 && is_delim(p[5])) {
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
