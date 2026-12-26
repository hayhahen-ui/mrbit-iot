cmake_minimum_required(VERSION 3.22)
set(ENV{IDF_COMPONENT_MANAGER} 0)
set(IDF_TARGET esp32s3)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
idf_build_set_property(MINIMAL_BUILD ON)
project(lte_replay)

idf_build_get_property(components BUILD_COMPONENTS)
foreach(component IN LISTS components)
    if(component MATCHES "^(esp_wifi|esp_phy|esp_coex|bt|esp_sdr|lte_.*|lwip|esp_netif)$")
        message(FATAL_ERROR "Radio/network component in replay build: ${component}")
    endif()
endforeach()

# Run even on an incremental build, including after a failed audit.
add_custom_target(check_replay ALL
    COMMAND ${CMAKE_COMMAND} -DNM=${CMAKE_NM} -DELF=$<TARGET_FILE:lte_replay.elf>
            -P ${CMAKE_CURRENT_SOURCE_DIR}/check_symbols.cmake
    DEPENDS lte_replay.elf
    VERBATIM)
add_dependencies(gen_project_binary check_replay)
