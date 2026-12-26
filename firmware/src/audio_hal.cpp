#include "audio_hal.h"

#if defined(ARDUINO_ARCH_ESP32) && defined(MRBIT_BOARD_ES3C28P)
#include <Arduino.h>
#include "driver/gpio.h"
#include "driver/i2s_std.h"
#include "es8311.h"
#include "pcm_proc.h"

// ES3C28P: mot cong I2S0 full-duplex chung MCLK/BCLK/WS noi ES8311.
// Codec slave, MCLK = 256*16k = 4.096 MHz, slot stereo 32-bit, data 16-bit.
// Ban song cong o tang ung dung: thu thi mute loa cung (GPIO1 HIGH + DAC mute),
// phat thi dong cong mic (bo mau thu). Clock I2S chay lien tuc cho codec.
namespace {
constexpr size_t kStageFrames = 240;
constexpr size_t kDmaDescriptors = 6;
int16_t gRxStorage[cfg::kMicRingSamples];
int16_t gTxStorage[cfg::kAmpRingSamples];
pcm::Ring gRxRing(gRxStorage, cfg::kMicRingSamples);
pcm::Ring gTxRing(gTxStorage, cfg::kAmpRingSamples);
i2s_chan_handle_t gTx = nullptr;
i2s_chan_handle_t gRx = nullptr;
Es8311 gCodec;
int16_t gStereo[kStageFrames * 2];
int16_t gMono[kStageFrames];

void ampPinOff_() { gpio_set_level(static_cast<gpio_num_t>(cfg::kAmpEn), 1); }
void initAmpPin_() {
  gpio_config_t io = {};
  io.pin_bit_mask = 1ULL << cfg::kAmpEn;
  io.mode = GPIO_MODE_OUTPUT;
  io.pull_up_en = GPIO_PULLUP_ENABLE;   // reset/boot -> HIGH -> ampli tat
  io.pull_down_en = GPIO_PULLDOWN_DISABLE;
  io.intr_type = GPIO_INTR_DISABLE;
  gpio_config(&io);
  ampPinOff_();
}
}  // namespace

AudioHal& AudioHal::instance() {
  static AudioHal inst;
  return inst;
}

bool AudioHal::begin(cfg::MicType mic) {
  mic_ = mic;
  ready_ = false;
  micOn_ = false;
  ampOn_ = false;
  initAmpPin_();  // fail-safe truoc khi lam gi khac
  i2s_chan_config_t ch = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
  ch.dma_desc_num = kDmaDescriptors;
  ch.dma_frame_num = kStageFrames;
  ch.auto_clear = true;
  if (i2s_new_channel(&ch, &gTx, &gRx) != ESP_OK) {
    Serial.println("[audio] I2S0 full-duplex init FAILED");
    return false;
  }
  i2s_std_config_t std = {};
  std.clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(cfg::kSampleRate);
  std.clk_cfg.mclk_multiple = I2S_MCLK_MULTIPLE_256;
  std.slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO);
  std.slot_cfg.slot_bit_width = I2S_SLOT_BIT_WIDTH_32BIT;
  std.slot_cfg.slot_mask = I2S_STD_SLOT_BOTH;
  std.gpio_cfg.mclk = static_cast<gpio_num_t>(cfg::kI2sMclk);
  std.gpio_cfg.bclk = static_cast<gpio_num_t>(cfg::kI2sBclk);
  std.gpio_cfg.ws = static_cast<gpio_num_t>(cfg::kI2sWs);
  std.gpio_cfg.dout = static_cast<gpio_num_t>(cfg::kI2sDout);
  std.gpio_cfg.din = static_cast<gpio_num_t>(cfg::kI2sDin);
  std.gpio_cfg.invert_flags.mclk_inv = false;
  std.gpio_cfg.invert_flags.bclk_inv = false;
  std.gpio_cfg.invert_flags.ws_inv = false;
  if (i2s_channel_init_std_mode(gTx, &std) != ESP_OK ||
      i2s_channel_init_std_mode(gRx, &std) != ESP_OK) {
    Serial.println("[audio] I2S std init FAILED");
    return false;
  }
  // Bat clock truoc khi cau hinh codec (ES8311 can MCLK/BCLK/WS dang chay).
  if (i2s_channel_enable(gTx) != ESP_OK || i2s_channel_enable(gRx) != ESP_OK) {
    Serial.println("[audio] I2S enable FAILED");
    return false;
  }
  if (!gCodec.begin(cfg::kI2cSda, cfg::kI2cScl, cfg::kEs8311Addr)) {
    Serial.println("[audio] ES8311 init FAILED");
    return false;
  }
  gCodec.setVolume(cfg::kEs8311Volume);
  gCodec.setMicGainDb(cfg::kEs8311MicGainDb);
  gCodec.dacMute(true);
  ampPinOff_();
  ready_ = true;
  Serial.println("[audio] ES8311 ready 16kHz MCLK 4.096MHz");
  return true;
}

bool AudioHal::beginMic_() { return ready_; }
bool AudioHal::beginAmp_() { return ready_; }

void AudioHal::micEnable(bool on) {
  if (!ready_) return;
  if (on) {
    ampEnable(false);  // ban song cong: mute loa cung truoc khi thu
    // RX clocks continue during playback. Discard queued DMA before opening PTT.
    for (size_t i = 0; i < kDmaDescriptors; ++i) {
      if (!readDmaPcm16_(gMono, kStageFrames)) break;
    }
    gRxRing.reset();
    micOn_ = true;
  } else {
    micOn_ = false;
    gRxRing.reset();
  }
}

size_t AudioHal::readDmaPcm16_(int16_t* dst, size_t maxSamples) {
  if (maxSamples > kStageFrames) maxSamples = kStageFrames;
  size_t bytes = 0;
  if (i2s_channel_read(gRx, gStereo, maxSamples * 2 * sizeof(int16_t), &bytes, 0) != ESP_OK) {
    return 0;
  }
  const size_t frames = bytes / (2 * sizeof(int16_t));
  for (size_t i = 0; i < frames; ++i) dst[i] = gStereo[2 * i];  // slot trai
  return frames;
}

size_t AudioHal::pumpMic() {
  if (!ready_) return 0;
  if (!micOn_) {
    readDmaPcm16_(gMono, kStageFrames);  // xa mau cu, tranh vong thu sau
    return 0;
  }
  const size_t n = readDmaPcm16_(gMono, kStageFrames);
  if (n == 0) return 0;
  const size_t w = gRxRing.write(gMono, n);
  micDropped_ += n - w;
  return n;
}

size_t AudioHal::micRead(int16_t* dst, size_t maxSamples) { return gRxRing.read(dst, maxSamples); }
size_t AudioHal::micQueued() const { return gRxRing.available(); }

void AudioHal::ampEnable(bool on) {
  if (!ready_) {
    ampPinOff_();
    ampOn_ = false;
    return;
  }
  if (on) {
    if (ampOn_) return;
    micEnable(false);  // ban song cong: dong cong mic truoc khi phat
    gTxRing.reset();
    gCodec.dacMute(false);
    gpio_set_level(static_cast<gpio_num_t>(cfg::kAmpEn), 0);  // LOW = bat ampli
    ampOn_ = true;
  } else {
    ampPinOff_();  // tat ampli cung truoc
    gCodec.dacMute(true);
    gTxRing.reset();
    ampOn_ = false;
  }
}

size_t AudioHal::ampPush(const int16_t* src, size_t n) {
  if (!ampOn_ || !src) return 0;
  const size_t w = gTxRing.write(src, n);
  ampDropped_ += n - w;
  return w;
}

size_t AudioHal::ampQueued() const { return gTxRing.available(); }
size_t AudioHal::ampSpace() const { return gTxRing.space(); }

size_t AudioHal::ampPump() {
  if (!ampOn_) return 0;
  size_t total = 0;
  for (int iter = 0; iter < 4; ++iter) {
    const size_t n = gTxRing.peek(gMono, kStageFrames);
    if (n == 0) break;
    for (size_t i = 0; i < n; ++i) {
      gStereo[2 * i] = gMono[i];
      gStereo[2 * i + 1] = gMono[i];
    }
    size_t written = 0;
    const esp_err_t e =
        i2s_channel_write(gTx, gStereo, n * 2 * sizeof(int16_t), &written, 20);
    const size_t accepted = written / (2 * sizeof(int16_t));
    gTxRing.consume(accepted);
    total += accepted;
    if (e != ESP_OK || accepted < n) break;
  }
  return total;
}

#elif defined(ARDUINO_ARCH_ESP32)
#include <Arduino.h>
#include "driver/gpio.h"
#include "driver/i2s_std.h"
#include "pcm_proc.h"

namespace {
constexpr size_t kDmaStageSamples = 512;  // 32-bit raw moi lan doc DMA (~32 ms @16k)
int16_t gRxStorage[cfg::kMicRingSamples];
int16_t gTxStorage[cfg::kAmpRingSamples];
pcm::Ring gRxRing(gRxStorage, cfg::kMicRingSamples);
pcm::Ring gTxRing(gTxStorage, cfg::kAmpRingSamples);
i2s_chan_handle_t gMicRx = nullptr;
i2s_chan_handle_t gAmpTx = nullptr;
uint32_t gRawDma[kDmaStageSamples];
int16_t gStage[kDmaStageSamples];

void initAmpShutdownPin_() {
  gpio_config_t io = {};
  io.pin_bit_mask = 1ULL << cfg::kAmpSdMode;
  io.mode = GPIO_MODE_OUTPUT;
  io.pull_up_en = GPIO_PULLUP_DISABLE;
  io.pull_down_en = GPIO_PULLDOWN_ENABLE;  // reset/boot -> SD_MODE thap -> amp shutdown
  io.intr_type = GPIO_INTR_DISABLE;
  gpio_config(&io);
  gpio_set_level(static_cast<gpio_num_t>(cfg::kAmpSdMode), 0);
}
}  // namespace

AudioHal& AudioHal::instance() {
  static AudioHal inst;
  return inst;
}

bool AudioHal::begin(cfg::MicType mic) {
  mic_ = mic;
  ready_ = false;
  micOn_ = false;
  ampOn_ = false;
  initAmpShutdownPin_();  // fail-safe truoc khi lam gi khac
  if (!beginMic_()) {
    Serial.println("[audio] I2S mic init FAILED");
    return false;
  }
  if (!beginAmp_()) {
    Serial.println("[audio] I2S amp init FAILED");
    return false;
  }
  ready_ = true;
  return true;
}

bool AudioHal::beginMic_() {
  // I2S0 RX: INMP441 24-bit MSB-le-trai trong slot 32-bit (Philips, 64 SCK/frame
  // theo datasheet INMP441 "I2S Interface"); SPH0645 18-bit trong 24-bit word, MSB
  // format (datasheet SPH0645LM4H "I2S Output"). Chon mic bang cfg::kMicType.
  i2s_chan_config_t ch = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
  ch.dma_desc_num = 6;
  ch.dma_frame_num = 240;  // ~180 ms tong buffer mono 32-bit
  if (i2s_new_channel(&ch, nullptr, &gMicRx) != ESP_OK) return false;
  i2s_std_config_t std = {};
  std.clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(cfg::kSampleRate);
  if (mic_ == cfg::MicType::Sph0645) {
    std.slot_cfg = I2S_STD_MSB_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO);
  } else {
    std.slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_MONO);
  }
  std.slot_cfg.slot_mask = I2S_STD_SLOT_LEFT;  // L/R hoac SEL noi GND -> du lieu o slot trai
  std.gpio_cfg.mclk = I2S_GPIO_UNUSED;
  std.gpio_cfg.bclk = static_cast<gpio_num_t>(cfg::kMicBck);
  std.gpio_cfg.ws = static_cast<gpio_num_t>(cfg::kMicWs);
  std.gpio_cfg.dout = I2S_GPIO_UNUSED;
  std.gpio_cfg.din = static_cast<gpio_num_t>(cfg::kMicSd);
  std.gpio_cfg.invert_flags.mclk_inv = false;
  std.gpio_cfg.invert_flags.bclk_inv = false;
  std.gpio_cfg.invert_flags.ws_inv = false;
  if (i2s_channel_init_std_mode(gMicRx, &std) != ESP_OK) {
    i2s_del_channel(gMicRx);
    gMicRx = nullptr;
    return false;
  }
  return true;
}

bool AudioHal::beginAmp_() {
  // I2S1 TX: MAX98357A nhan I2S chuan 16 kHz, phat mono ra ca 2 slot (SD_MODE chon kenh nao cung co).
  i2s_chan_config_t ch = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_1, I2S_ROLE_MASTER);
  ch.dma_desc_num = 6;
  ch.dma_frame_num = 240;
  ch.auto_clear = true;  // khong co du lieu -> day so 0, tranh phat lap lai mau cu
  if (i2s_new_channel(&ch, &gAmpTx, nullptr) != ESP_OK) return false;
  i2s_std_config_t std = {};
  std.clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(cfg::kSampleRate);
  std.slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_MONO);
  std.slot_cfg.slot_mask = I2S_STD_SLOT_BOTH;
  std.gpio_cfg.mclk = I2S_GPIO_UNUSED;
  std.gpio_cfg.bclk = static_cast<gpio_num_t>(cfg::kAmpBck);
  std.gpio_cfg.ws = static_cast<gpio_num_t>(cfg::kAmpWs);
  std.gpio_cfg.dout = static_cast<gpio_num_t>(cfg::kAmpDout);
  std.gpio_cfg.din = I2S_GPIO_UNUSED;
  std.gpio_cfg.invert_flags.mclk_inv = false;
  std.gpio_cfg.invert_flags.bclk_inv = false;
  std.gpio_cfg.invert_flags.ws_inv = false;
  if (i2s_channel_init_std_mode(gAmpTx, &std) != ESP_OK) {
    i2s_del_channel(gAmpTx);
    gAmpTx = nullptr;
    return false;
  }
  // Channel de disabled (mute) cho den khi ampEnable(true).
  return true;
}

void AudioHal::micEnable(bool on) {
  if (!ready_ || !gMicRx || on == micOn_) return;
  if (on) {
    gRxRing.reset();
    if (i2s_channel_enable(gMicRx) == ESP_OK) micOn_ = true;
  } else {
    i2s_channel_disable(gMicRx);
    gRxRing.reset();
    micOn_ = false;
  }
}

size_t AudioHal::readDmaPcm16_(int16_t* dst, size_t maxSamples) {
  if (maxSamples > kDmaStageSamples) maxSamples = kDmaStageSamples;
  size_t bytes = 0;
  if (i2s_channel_read(gMicRx, gRawDma, maxSamples * sizeof(uint32_t), &bytes, 0) != ESP_OK) return 0;
  const size_t n = bytes / sizeof(uint32_t);
  for (size_t i = 0; i < n; ++i) dst[i] = pcm::raw32ToPcm16(gRawDma[i]);
  return n;
}

size_t AudioHal::pumpMic() {
  if (!ready_ || !micOn_) return 0;
  const size_t n = readDmaPcm16_(gStage, kDmaStageSamples);
  if (n == 0) return 0;
  const size_t w = gRxRing.write(gStage, n);
  micDropped_ += n - w;
  return n;
}

size_t AudioHal::micRead(int16_t* dst, size_t maxSamples) { return gRxRing.read(dst, maxSamples); }
size_t AudioHal::micQueued() const { return gRxRing.available(); }

void AudioHal::ampEnable(bool on) {
  if (!ready_ || !gAmpTx) return;
  if (on) {
    if (ampOn_) return;
    gTxRing.reset();
    if (i2s_channel_enable(gAmpTx) != ESP_OK) return;
    gpio_set_level(static_cast<gpio_num_t>(cfg::kAmpSdMode), 1);
    ampOn_ = true;
  } else {
    // Fail-safe: tat SD_MODE truoc (shutdown cung), sau do moi stop clock TX.
    gpio_set_level(static_cast<gpio_num_t>(cfg::kAmpSdMode), 0);
    if (ampOn_) i2s_channel_disable(gAmpTx);
    gTxRing.reset();
    ampOn_ = false;
  }
}

size_t AudioHal::ampPush(const int16_t* src, size_t n) {
  if (!ampOn_ || !src) return 0;
  const size_t w = gTxRing.write(src, n);
  ampDropped_ += n - w;
  return w;
}

size_t AudioHal::ampQueued() const { return gTxRing.available(); }
size_t AudioHal::ampSpace() const { return gTxRing.space(); }

size_t AudioHal::ampPump() {
  if (!ampOn_) return 0;
  int16_t chunk[pcm::kFrameSamples];
  size_t total = 0;
  for (int i = 0; i < 4; ++i) {
    const size_t n = gTxRing.peek(chunk, pcm::kFrameSamples);
    if (n == 0) break;
    size_t written = 0;
    const esp_err_t e = i2s_channel_write(gAmpTx, chunk, n * sizeof(int16_t), &written, 20);
    const size_t accepted = written / sizeof(int16_t);
    gTxRing.consume(accepted);
    total += accepted;
    if (e != ESP_OK || accepted < n) break;
  }
  return total;
}

#else  // host build: stub de file van bien dich

AudioHal& AudioHal::instance() {
  static AudioHal inst;
  return inst;
}
bool AudioHal::begin(cfg::MicType mic) { mic_ = mic; return false; }
size_t AudioHal::pumpMic() { return 0; }
size_t AudioHal::micRead(int16_t*, size_t) { return 0; }
size_t AudioHal::micQueued() const { return 0; }
void AudioHal::micEnable(bool on) { micOn_ = on; }
void AudioHal::ampEnable(bool on) { ampOn_ = on; }
size_t AudioHal::ampPush(const int16_t*, size_t) { return 0; }
size_t AudioHal::ampPump() { return 0; }
size_t AudioHal::ampQueued() const { return 0; }
size_t AudioHal::ampSpace() const { return 0; }

#endif
