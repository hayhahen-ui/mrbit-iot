#include <stdio.h>
#include "main/replay.h"

int main(void) {
    replay_input input = {0};
    char buf[128];
    size_t size;
    while ((size = fread(buf, 1, sizeof(buf), stdin)) > 0) {
        replay_feed(&input, buf, size);
    }
    if (ferror(stdin) || input.length || input.discard) {
        fprintf(stderr, "Read error or incomplete record\n");
        return 1;
    }
    return 0;
}
