execute_process(COMMAND "${NM}" -C "${ELF}" OUTPUT_VARIABLE symbols
                RESULT_VARIABLE status)
if(NOT status STREQUAL "0" OR NOT symbols MATCHES " [Tt] app_main[\r\n]")
    message(FATAL_ERROR "Cannot inspect unstripped app ELF")
endif()
# ROM linker scripts also define absolute addresses for unused chip functions.
# Check linked code, weak symbols and unresolved references.
string(REGEX MATCH " [TtWwU] [^\n]*(esp_wifi_|esp_phy_|esp_bt_|esp_ble_|esp_sdr_|ieee80211_|force_tx|prach|lte_attach|rf_tx|phy_tx)[^\n]*" forbidden "${symbols}")
if(forbidden)
    message(FATAL_ERROR "Forbidden radio symbol: ${forbidden}")
endif()
message(STATUS "LTE replay symbol check passed")
