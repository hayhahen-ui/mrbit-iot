#include "replay.h"

#include <errno.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

enum { PSS_BINS = 62 };
typedef struct {
    int16_t i;
    int16_t q;
} bin_iq;

// 3GPP TS 36.101, table 5.7.3-1. DL raster only, no tuning operation.
static int downlink_khz(int earfcn, int *band) {
    if (earfcn >= 0 && earfcn <= 599) {
        *band = 1;
        return 2110000 + 100 * earfcn;
    }
    if (earfcn >= 2750 && earfcn <= 3449) {
        *band = 7;
        return 2620000 + 100 * (earfcn - 2750);
    }
    return 0;
}

// Squared normalized correlation with the conjugate PSS (TS 36.211 §6.11.1).
// The caller supplies aligned FFT bins -31..-1,+1..+31, excluding DC.
static double score(const bin_iq *bins, int root, double energy) {
    double real = 0, imag = 0;
    for (int k = 0; k < PSS_BINS; ++k) {
        int n = k < 31 ? k : k + 1;
        int phase = (root * n * (n + 1) / 2) % 63;
        double angle = 6.283185307179586 * phase / 63;
        double c = cos(angle), s = sin(angle);
        real += bins[k].i * c - bins[k].q * s;
        imag += bins[k].i * s + bins[k].q * c;
    }
    return (real * real + imag * imag) / (PSS_BINS * energy);
}

static int read_number(char **cursor, char separator, int *out) {
    char *end;
    errno = 0;
    long value = strtol(*cursor, &end, 10);
    if (errno || end == *cursor || *end != separator ||
        value < INT16_MIN || value > INT16_MAX) {
        return 0;
    }
    *out = (int)value;
    *cursor = end + (separator != '\0');
    return 1;
}

static void analyze(char *line) {
    int earfcn, band;
    if (!read_number(&line, ',', &earfcn)) {
        puts("INVALID");
        return;
    }
    int khz = downlink_khz(earfcn, &band);
    if (!khz) {
        puts("OUT_OF_PLAN");
        return;
    }

    bin_iq bins[PSS_BINS];
    double energy = 0;
    for (int k = 0; k < PSS_BINS; ++k) {
        int i, q;
        char separator = k == PSS_BINS - 1 ? '\0' : ',';
        if (!read_number(&line, ',', &i) || !read_number(&line, separator, &q)) {
            puts("INVALID");
            return;
        }
        bins[k] = (bin_iq){i, q};
        energy += (double)i * i + (double)q * q;
    }

    static const int roots[] = {25, 29, 34};
    int best_id = -1;
    double best = 0;
    if (energy > 0) {
        for (int id = 0; id < 3; ++id) {
            double candidate = score(bins, roots[id], energy);
            if (candidate > best) {
                best_id = id;
                best = candidate;
            }
        }
    }
    printf("REPLAY B%d %d kHz ", band, khz);
    if (best >= 0.80) {
        printf("PSS_CANDIDATE NID2=%d score=%.4f\n", best_id, best);
    } else {
        puts("NO_MATCH");
    }
}

void replay_feed(replay_input *input, const char *data, size_t size) {
    for (size_t j = 0; j < size; ++j) {
        char ch = data[j];
        if (ch == '\n') {
            if (input->discard) {
                puts("INVALID");
            } else {
                if (input->length && input->line[input->length - 1] == '\r') {
                    --input->length;
                }
                input->line[input->length] = '\0';
                analyze(input->line);
            }
            fflush(stdout);
            input->length = 0;
            input->discard = 0;
        } else if (ch == '\0' || input->length == sizeof(input->line) - 1) {
            input->discard = 1;
        } else if (!input->discard) {
            input->line[input->length++] = ch;
        }
    }
}
