#include "ui_model.h"

#include <stdint.h>
#include <string.h>

ui_button_t ui_hit_test(int x, int y) {
  if (x >= UI_REPLAY_X0 && x <= UI_REPLAY_X1 && y >= UI_REPLAY_Y0 && y <= UI_REPLAY_Y1) return UI_BTN_REPLAY;
  return UI_BTN_NONE;
}

typedef struct {
  uint16_t cp;
  char ascii;
} map_entry_t;

/* Bảng chuyển dấu tiếng Việt + Latin-1 thường gặp sang ASCII cho font 5x7. */
static const map_entry_t k_map[] = {
    {0x00C0, 'A'}, {0x00C1, 'A'}, {0x00C2, 'A'}, {0x00C3, 'A'}, {0x00C8, 'E'}, {0x00C9, 'E'}, {0x00CA, 'E'},
    {0x00CC, 'I'}, {0x00CD, 'I'}, {0x00D2, 'O'}, {0x00D3, 'O'}, {0x00D4, 'O'}, {0x00D5, 'O'}, {0x00D9, 'U'},
    {0x00DA, 'U'}, {0x00DD, 'Y'}, {0x00E0, 'a'}, {0x00E1, 'a'}, {0x00E2, 'a'}, {0x00E3, 'a'}, {0x00E8, 'e'},
    {0x00E9, 'e'}, {0x00EA, 'e'}, {0x00EC, 'i'}, {0x00ED, 'i'}, {0x00F2, 'o'}, {0x00F3, 'o'}, {0x00F4, 'o'},
    {0x00F5, 'o'}, {0x00F9, 'u'}, {0x00FA, 'u'}, {0x00FD, 'y'}, {0x00DF, 's'}, {0x00E7, 'c'}, {0x00C7, 'C'},
    {0x00F1, 'n'}, {0x00D1, 'N'}, {0x00FC, 'u'}, {0x00DC, 'U'}, {0x00F6, 'o'}, {0x00D6, 'O'}, {0x00E4, 'a'},
    {0x00C4, 'A'},
    /* Ă ă Â-wrapper (U+0102/0103) */
    {0x0102, 'A'}, {0x0103, 'a'},
    /* Đ đ */
    {0x0110, 'D'}, {0x0111, 'd'},
    /* Ơ ơ Ư ư */
    {0x01A0, 'O'}, {0x01A1, 'o'}, {0x01AF, 'U'}, {0x01B0, 'u'},
    /* Khối Latin Extended Additional: U+1EA0..U+1EF9 (A/E/I/O/U/Y có dấu nặng/hỏi/ngã + mũ/móc) */
    {0x1EA0, 'A'}, {0x1EA1, 'a'}, {0x1EA2, 'A'}, {0x1EA3, 'a'}, {0x1EA4, 'A'}, {0x1EA5, 'a'}, {0x1EA6, 'A'},
    {0x1EA7, 'a'}, {0x1EA8, 'A'}, {0x1EA9, 'a'}, {0x1EAA, 'A'}, {0x1EAB, 'a'}, {0x1EAC, 'A'}, {0x1EAD, 'a'},
    {0x1EAE, 'A'}, {0x1EAF, 'a'}, {0x1EB0, 'A'}, {0x1EB1, 'a'}, {0x1EB2, 'A'}, {0x1EB3, 'a'}, {0x1EB4, 'A'},
    {0x1EB5, 'a'}, {0x1EB6, 'A'}, {0x1EB7, 'a'},
    {0x1EB8, 'E'}, {0x1EB9, 'e'}, {0x1EBA, 'E'}, {0x1EBB, 'e'}, {0x1EBC, 'E'}, {0x1EBD, 'e'}, {0x1EBE, 'E'},
    {0x1EBF, 'e'}, {0x1EC0, 'E'}, {0x1EC1, 'e'}, {0x1EC2, 'E'}, {0x1EC3, 'e'}, {0x1EC4, 'E'}, {0x1EC5, 'e'},
    {0x1EC6, 'E'}, {0x1EC7, 'e'},
    {0x1EC8, 'I'}, {0x1EC9, 'i'}, {0x1ECA, 'I'}, {0x1ECB, 'i'},
    {0x1ECC, 'O'}, {0x1ECD, 'o'}, {0x1ECE, 'O'}, {0x1ECF, 'o'}, {0x1ED0, 'O'}, {0x1ED1, 'o'}, {0x1ED2, 'O'},
    {0x1ED3, 'o'}, {0x1ED4, 'O'}, {0x1ED5, 'o'}, {0x1ED6, 'O'}, {0x1ED7, 'o'}, {0x1ED8, 'O'}, {0x1ED9, 'o'},
    {0x1EDA, 'O'}, {0x1EDB, 'o'}, {0x1EDC, 'O'}, {0x1EDD, 'o'}, {0x1EDE, 'O'}, {0x1EDF, 'o'}, {0x1EE0, 'O'},
    {0x1EE1, 'o'}, {0x1EE2, 'O'}, {0x1EE3, 'o'},
    {0x1EE4, 'U'}, {0x1EE5, 'u'}, {0x1EE6, 'U'}, {0x1EE7, 'u'}, {0x1EE8, 'U'}, {0x1EE9, 'u'}, {0x1EEA, 'U'},
    {0x1EEB, 'u'}, {0x1EEC, 'U'}, {0x1EED, 'u'}, {0x1EEE, 'U'}, {0x1EEF, 'u'}, {0x1EF0, 'U'}, {0x1EF1, 'u'},
    {0x1EF2, 'Y'}, {0x1EF3, 'y'}, {0x1EF4, 'Y'}, {0x1EF5, 'y'}, {0x1EF6, 'Y'}, {0x1EF7, 'y'}, {0x1EF8, 'Y'},
    {0x1EF9, 'y'},
};

static char map_cp(uint32_t cp) {
  for (size_t i = 0; i < sizeof(k_map) / sizeof(k_map[0]); i++) {
    if (k_map[i].cp == cp) return k_map[i].ascii;
  }
  return '?';
}

void ui_utf8_to_ascii(const char *in, char *out, size_t cap) {
  if (!out || cap == 0) return;
  size_t o = 0;
  const unsigned char *s = (const unsigned char *)(in ? in : "");
  while (*s) {
    uint32_t cp;
    int extra;
    if (*s < 0x80) {
      cp = *s;
      extra = 0;
    } else if ((*s & 0xE0) == 0xC0) {
      cp = *s & 0x1F;
      extra = 1;
    } else if ((*s & 0xF0) == 0xE0) {
      cp = *s & 0x0F;
      extra = 2;
    } else if ((*s & 0xF8) == 0xF0) {
      cp = *s & 0x07;
      extra = 3;
    } else {
      s++;
      continue;
    }
    s++;
    for (int i = 0; i < extra; i++) {
      if ((*s & 0xC0) != 0x80) {
        cp = 0xFFFD;
        break;
      }
      cp = (cp << 6) | (*s & 0x3F);
      s++;
    }
    char c;
    if (cp < 0x80) c = (char)cp;
    else if (cp >= 0x110000) c = '?';
    else c = map_cp(cp);
    if (o + 1 < cap) out[o++] = c;
  }
  out[o] = '\0';
}

int ui_battery_percent(int millivolts) {
  if (millivolts <= 3200) return 0;
  if (millivolts >= 4200) return 100;
  return (millivolts - 3200) * 100 / 1000;
}

int ui_battery_mv_from_adc(int adc_mv, int divider) {
  if (divider < 1) divider = 1;
  return adc_mv * divider;
}
