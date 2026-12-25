#pragma once
#include <stdio.h>
#include <string.h>

static int g_checks = 0;
static int g_fails = 0;

#define CHECK(cond)                                                          \
  do {                                                                       \
    g_checks++;                                                              \
    if (!(cond)) {                                                           \
      g_fails++;                                                             \
      fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);        \
    }                                                                        \
  } while (0)

#define CHECK_STR(actual, expected)                                          \
  do {                                                                       \
    g_checks++;                                                              \
    if (strcmp((actual), (expected)) != 0) {                                 \
      g_fails++;                                                             \
      fprintf(stderr, "FAIL %s:%d: got \"%s\", expected \"%s\"\n", __FILE__, \
              __LINE__, (actual), (expected));                               \
    }                                                                        \
  } while (0)

static inline int harness_summary(const char *name) {
  printf("%s: %d checks, %d failures\n", name, g_checks, g_fails);
  return g_fails ? 1 : 0;
}
