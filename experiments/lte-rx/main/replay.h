#pragma once

#include <stddef.h>

typedef struct {
    char line[1024];
    size_t length;
    int discard;
} replay_input;

// One LF-terminated line per candidate. Invalid records are discarded as a unit.
void replay_feed(replay_input *input, const char *data, size_t size);
