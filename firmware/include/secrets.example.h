#pragma once
// Built-in placeholders only. Do not copy to secrets.h: provisioning is runtime-only.
#define WIFI_SSID "CHANGE_ME"
#define WIFI_PASSWORD "CHANGE_ME"
#define GATEWAY_WSS_URL "wss://iot.example.com/ws"
#define DEVICE_ID "mrbit-iot-001"
#define DEVICE_TOKEN "CHANGE_ME"  // credential rieng tung may, cap qua provisioning

// CA pin cua gateway (PEM). Chon 1 trong 3 cach:
//  1) Use a public CA define (never a TLS private key):
//       #define GATEWAY_CA_PEM R"PEM(-----BEGIN CERTIFICATE-----...-----END CERTIFICATE-----)PEM"
//  2) Provisioning LittleFS: upload PEM vao /certs/gateway_ca.pem (uu tien khi khong co define)
//  3) Them file include/gateway_ca_local.h (gitignored) chua #define GATEWAY_CA_PEM ...
// Thieu CA hop le -> firmware khong mo WSS (fail-safe), khong tat xac thuc chung chi.
