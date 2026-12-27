# Kaizen Hyperagent — a56da1d

## Admission and recovery

- Device upgrades require TLS. Behind Render, `WS_TRUST_TLS_PROXY=1` is only safe when the origin is isolated and the proxy **overwrites** `X-Forwarded-Proto`. Direct HTTP is denied by default. Never enable this flag on an origin reachable without that proxy. Give every device its own ID and token; do not reuse browser, journal or provisioning tokens.
- Firmware sends one correlated ping every 15 s; an unanswered probe closes the transport after 30 s regardless of other traffic. An HTTP rejection indicating bad credentials, policy or protocol latches until reconfiguration/reboot. 408/425/429 and 5xx retry with a monotonically growing ceiling and delay jitter in 75–100% of that ceiling. Verified certificate failures stop retries. Timeout, link loss and queue overflow do not replay a turn.
- `/healthz` exposes aggregate `funnel` counts (process-local). Serial `[funnel]` lines identify connection/hello/playback stages without tokens, device identifiers or transcripts in those event lines. Counters count events, not unique users or sessions across restarts.
- The canonical ES3C28P package is `web/firmware/es3c28p`. Old URLs resolve to the same bytes. The single app is stored as `firmware.bin.b64` in Git and served as raw `firmware.bin`; checksums cover decoded bytes. Use `node -e 'if (!require("./server/es3c28p-firmware").verifyFirmwarePackage("web/firmware/es3c28p").ok) process.exit(1)'` to verify the package directly from a checkout. One app image plus bootloader, partition table and initial otadata are needed for initial USB install. Browser downloads verify SHA-256; the ROM flash readback uses MD5 solely as its device-supported integrity check, not as a signature. Release builds use runtime provisioning and compile out signed OTA by default.
- `/translate` and `/api/conversation/turn` return 422 `translation_unavailable` without translated text when no usable translation exists. Same-language `identity` remains explicit. Consumers must not retry with the source text as TTS output.

## Signed OTA (opt-in ESP32-S3 lab build; not a public release)

Use a custom, verified ESP-IDF bootloader/Arduino build with Secure Boot, app rollback, and hardware anti-rollback all enabled. A secure factory installation must preinitialize NVS namespace `mrbit-ota`, key `floor` (`u32`), to the installed app's positive secure version. Missing/corrupt floor refuses an update. The bootloader/eFuse floor and app image metadata—not an HTTP version string—are authoritative. Never program an eFuse or enable Secure Boot as part of a host test.

Enable `MRBIT_ENABLE_SIGNED_OTA=1` only in that build. Supply `ota_trust.h` with the public PEM CA (`kOtaServerCaPem`), pinned ECDSA public key PEM (`kOtaSigningPublicKeyPem`) and fixed `https://` URLs (`kOtaManifestUrl`, `kOtaSignatureUrl`, `kOtaImageUrl`). Keep all private keys offline and outside this repository/build. On an approved release bench, `node tools/create-ota-manifest.js firmware.bin release.manifest` emits the canonical 44-byte manifest, to be signed over the exact bytes with the approved offline ECDSA/SHA-256 signer (DER signature). Serve the manifest, detached signature and secure-boot-signed app as fixed-size HTTPS objects without redirects or chunked encoding. `ota_apply` is a local USB Serial command, accepted only while Idle with valid Wi-Fi/time.

The OTA adapter authenticates the manifest, stages and verifies the exact image/hash/version in the inactive slot, commits the new version reservation, then opens a fresh NVS handle and compares its value before selecting the slot. A failed reservation prevents activation; a failure after reservation is never cleared or retried at the same version. The new slot is confirmed only on the pending-verify path with a satisfactory local audio init and a matching reservation; IDF then handles committing the boot version. Validate exact bootloader configuration and power-loss behavior on hardware before pilot approval. This does not claim old firmware cannot boot *before* the new version is confirmed. USB recovery on unlocked hardware is not secured by this OTA protocol.

## Evidence ladder and stop criteria

`node tools/pilot-evidence.js report.json` returns the highest complete tier and the next missing checks. Every check is `{ "artifactSha256": "…", "passed": 1, "total": 1, "ref": "reviewable log or evidence ID" }` under `checks`; the same SHA-256 is also required at the top level. The tool checks completeness and consistency; it does not attest to what happened in the lab.

| Tier | Required evidence |
|---|---|
| Build | Compile, canonical manifest/hash and credential guard (`compile`, `manifest_sha`, `credential_guard`). |
| Host | Node gateway/PWA and simulated serial, standalone C++ and C, PlatformIO Unity (`node`, `cpp`, `c`, `unity`). |
| Bench | Verified board, real WSS interruption and amp mute, signed OTA downgrade rejection and power cuts around each commit (`es3c28p`, `wss_link_loss`, `ota_power_loss`, `ota_downgrade`, `ptt_mute`). No LTE/5G transmission is needed or allowed. |
| Pilot | Defined observation window, stage totals, stop criteria and human approval (`window`, `funnel`, `stop_criteria`, `operator_review`). |

Stop if the amp plays without a matched, current translation, an older OTA version boots after confirmation, hashes differ, a credential enters an artifact/log, or evidence cannot be tied to the release SHA. Host results and a successful compile are not bench/pilot evidence.
