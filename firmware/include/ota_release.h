#pragma once
#if defined(MRBIT_ENABLE_SIGNED_OTA) && MRBIT_ENABLE_SIGNED_OTA
bool applySignedOtaRelease();
bool confirmSignedOtaBoot(bool selfTestOk);
#endif
