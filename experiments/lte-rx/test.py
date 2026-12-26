"""Offline PSS fixtures, CLI regression tests and USB test input (stdlib only)."""

import cmath
import math
import random
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory


def record(channel, bins):
    values = [str(channel)]
    for sample in bins:
        values.extend([str(round(sample.real)), str(round(sample.imag))])
    return (",".join(values) + "\n").encode()


def fixture(channel, root, noise=0):
    # Independent two-part formula from TS 36.211, with a common phase rotation.
    rng = random.Random(123)
    bins = []
    for n in range(62):
        product = n * (n + 1) if n < 31 else (n + 1) * (n + 2)
        phase = 0.78 - math.pi * root * product / 63
        bins.append(cmath.rect(16000, phase) + noise * complex(rng.random(), rng.random()))
    return record(channel, bins)


class Replay(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.exe = Path(tmp.name) / "replay"
        subprocess.run([
            "cc", "-std=c11", "-Wall", "-Wextra", "-Werror", "-pedantic",
            "-O2", "host.c", "main/replay.c", "-lm", "-o", cls.exe,
        ], cwd=Path(__file__).parent, check=True)

    def replay(self, data):
        return subprocess.check_output([self.exe], input=data).decode().splitlines()

    def test_roots_and_noise(self):
        for nid, root in enumerate([25, 29, 34]):
            line, = self.replay(fixture(300, root, noise=2000))
            self.assertTrue(line.startswith(f"REPLAY B1 2140000 kHz PSS_CANDIDATE NID2={nid} "))

    def test_raster_and_extreme_samples(self):
        for channel, band, khz in [(0, 1, 2110000), (599, 1, 2169900),
                                   (2750, 7, 2620000), (3449, 7, 2689900)]:
            self.assertEqual(self.replay(record(channel, [-32768+32767j] * 62)),
                             [f"REPLAY B{band} {khz} kHz NO_MATCH"])

    def test_out_of_plan(self):
        for channel in [-1, 600, 2749, 3450, 18000, 20750]:
            self.assertEqual(self.replay(fixture(channel, 25)), ["OUT_OF_PLAN"])

    def test_silence_and_recovery(self):
        valid = fixture(3100, 34).replace(b"\n", b"\r\n")
        self.assertEqual(self.replay(record(300, [0] * 62) + valid), [
            "REPLAY B1 2140000 kHz NO_MATCH",
            "REPLAY B7 2655000 kHz PSS_CANDIDATE NID2=2 score=1.0000",
        ])

    def test_bad_input(self):
        good = fixture(300, 25)
        bad = [b"\n", b"scan\n", b"300,1,2\n", b"9" * 2000 + good,
               good[:-1] + b",0\n", good[:-1] + b"\x00\n", b"99999999999999999,0\n",
               record(300, [32768] * 62), record(300, [-32769] * 62)]
        lines = self.replay(b"".join(bad) + good)
        self.assertEqual(lines[:-1], ["INVALID"] * len(bad))
        self.assertIn("PSS_CANDIDATE NID2=0", lines[-1])

    def test_partial_record(self):
        result = subprocess.run([self.exe], input=fixture(300, 29)[:-1], capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b"")


if __name__ == "__main__":
    if sys.argv[1:] == ["--fixtures"]:
        sys.stdout.buffer.write(fixture(300, 25) + fixture(3100, 34) + record(300, [0] * 62))
    else:
        unittest.main()
