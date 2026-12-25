// Host test board profile ES3C28P: bien dich rieng voi -DMRBIT_BOARD_ES3C28P
// (run_host_tests.sh xu ly rieng file nay).
#include <cassert>
#include <cstdio>
#include "config.h"

int main() {
  assert(cfg::kBoardEs3c28p);
  assert(cfg::kMicType == cfg::MicType::Es8311);
  // Pinout LCDWIKI CR2025-MI6890 bang 2.1
  assert(cfg::kAmpEn == 1);
  assert(cfg::kI2sMclk == 4 && cfg::kI2sBclk == 5 && cfg::kI2sDin == 6);
  assert(cfg::kI2sWs == 7 && cfg::kI2sDout == 8);
  assert(cfg::kBatAdc == 9);
  assert(cfg::kTftCs == 10 && cfg::kTftMosi == 11 && cfg::kTftSck == 12);
  assert(cfg::kTftMiso == 13 && cfg::kTftDc == 46 && cfg::kTftBl == 45);
  assert(cfg::kPttViToForeign == 14 && cfg::kPttForeignToVi == 21);
  assert(cfg::kI2cScl == 15 && cfg::kI2cSda == 16);
  assert(cfg::kTouchInt == 17 && cfg::kTouchRst == 18);
  assert(cfg::kLedStatus == 42);
  assert(cfg::kEs8311Addr == 0x18 && cfg::kFt6336Addr == 0x38);
  assert(cfg::isForbiddenPin(35) && cfg::isForbiddenPin(36) && cfg::isForbiddenPin(37));
  assert(cfg::boardPinsOk());
  std::puts("test_board_es3c28p OK");
  return 0;
}
