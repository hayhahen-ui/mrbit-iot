#include "replay.h"
#include <stdlib.h>
#include "driver/usb_serial_jtag.h"
#include "driver/usb_serial_jtag_vfs.h"
#include "esp_err.h"
#include "sdkconfig.h"

#if !CONFIG_IDF_TARGET_ESP32S3 || !CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG
#error "Use the ESP32-S3 native USB replay profile"
#endif
#if CONFIG_ESP_WIFI_ENABLED || CONFIG_BT_ENABLED
#error "Replay requires Wi-Fi and Bluetooth disabled"
#endif

void app_main(void) {
    usb_serial_jtag_driver_config_t config = USB_SERIAL_JTAG_DRIVER_CONFIG_DEFAULT();
    config.rx_buffer_size = 2048;
    ESP_ERROR_CHECK(usb_serial_jtag_driver_install(&config));
    usb_serial_jtag_vfs_use_driver();
    static replay_input input;
    char chunk[128];
    for (;;) {
        int count = usb_serial_jtag_read_bytes(chunk, sizeof(chunk), portMAX_DELAY);
        if (count < 0) {
            abort();
        }
        replay_feed(&input, chunk, (size_t)count);
    }
}
