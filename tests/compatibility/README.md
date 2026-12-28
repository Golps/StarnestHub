# Starnest camera compatibility lab

Use this lab to exercise the same Starnest camera policy against Accfactory 0.4.4 and 1.0.0-beta.27. It compares **frozen sources**, including [the Starnest camera and restore code](https://github.com/Golps/StarnestHub/tree/f0d7a5bb5b4fd9823ec4adc07710bac89b516686) from 1.2.4. The installer still selects 0.4.4. The lab never installs a plugin, boots Homebridge, accepts household data or changes a hub. Use an ordinary account on a disposable Linux development machine.

## Run

Start in this directory. The standalone bundle includes the source cache. For a Git checkout, run the first command once with internet access. The other commands work offline.

```sh
python3 -I prepare.py
python3 -I selftest.py -v
python3 -I run.py --strict
python3 -I run.py --json > results.json
```

Use Linux with Python 3.10+, libseccomp.so.2, Node 24 (tested), GNU tar, gzip, OpenSSL 3, FFmpeg and ffprobe. The runner also accepts Node 22.20+ on 22.x or 26.x. It finds Node on PATH and resolves child tools from /usr/bin and /bin. Media fixtures require lavfi, libx264, libx265, AAC, Matroska, MP4 and `-fps_mode` support. No pip or npm installation is needed. Host FFmpeg is a fixture generator and decoder. A passing lab does not certify a production FFmpeg build, Homebridge 2.6.0 or its HAP version.

Both lanes must pass all 72 checks. Use `--only baseline` or `--only beta` to diagnose one lane. The default and `--strict` gates both reject failures, skipped cases, blockers, unexpected passes, duplicate or missing checks and source drift. JSON includes commit IDs, runtime versions, full patch hashes and matching edit counts. A green matrix does not qualify a beta for deployment.

## Google Home and Modern HomeKit preview

The normal matrix runs these experiments with invented data. They add no sign-in route, dashboard controls or configuration writes to Starnest. [The preview functions](tests/pilot.mjs) run inside the isolated worker. Never supply a real account, token, backup or household inventory.

**Google Home sign-in and API selection**

- `google.routing` and `google.session` run the pinned account managers with in-memory HTTP replies. Both lanes exercise legacy Google renewal and shutdown. Only beta.27 accepts the Google Home account. Check concurrent refresh, notification permission and fallback, camera authorization and terminal rejection. A successful sign-in alone says nothing about the available devices.
- `google.discovery`, `google.camera-mapping` and `google.camera-scope` map a synthetic migrated Nest Hello. The Protobuf input is an invented cache. The beta HomeGraph client receives decoded gRPC replies for discovery, traits, preferences and timeline events. A doorbell with no microphone status appears in discovery but lacks a complete operational mapping.
- `google.preflight`, `google.refusal` and `google.parity` preview a replacement for one Accfactory Google account. The two sign-in fields stand in for the result of the [upstream helper](https://github.com/n0rt0nthec4t/homebridge-nest-accfactory/tree/v1.0.0-beta.27/tools/macos-sign-in). A first sign-in defaults to Protobuf. A renewal keeps its existing API unless explicitly changed. HomeGraph is a separate choice. The preview rejects mixed Device Access setups, ambiguous settings, failed authorization and mismatched camera inventories. It returns only a status, matched source and count. `google.pending` rejects stale results if the account, configuration or camera privacy changes during sign-in or discovery.
- The comparison covers full online WebRTC camera rows after migration, including serial, camera type, exclusion, streaming, microphone, speaker and motion support. It does not certify the whole home, older camera transports, account ownership, push delivery or real Google responses. The baseline must refuse both experimental settings.

**Modern HomeKit and recovery**

- `modern.selection` previews one device override. Synthetic Apple hub and viewer versions must all be 27 or newer to opt in. `modern.controller` and `modern.privacy` use beta.27's HKSV3 module with HAP and encoder doubles. They check H.264 fallback, tier selection, withdrawal during startup, disabled-camera events and teardown. Baseline stays on H.264.
- `modern.publisher` runs the publisher's video options through FFmpeg with pipes replacing network endpoints. It decodes 22 H.264 frames in both lanes. The beta converts HEVC and needs a keyframe at the second segment. This does not measure Pi performance or test a live RTSPS reader.
- `pairing.pilot` restores an encrypted pre-trial backup over a synthetic Google Home and modern camera configuration. It checks main and child pairing files, cached identities, device choices, the prior configuration snapshot and a recording sentinel outside the restore set. It cannot validate Apple's timeline or restore cloud clips.

Before considering any rollout, use a separately authorized test household. Check real sign-in and renewal after restart, all authorized devices and events, then camera privacy and simultaneous recording and RTSPS on a Pi. Verify live view, two-way audio, clip upload, playback, export and pairing after rollback on Apple devices. [Upstream warns](https://github.com/n0rt0nthec4t/homebridge-nest-accfactory/blob/v1.0.0-beta.27/README.md#homekit-secure-video-hksv) that earlier clips may disappear when switching modes. Starting standard HKSV clears HKSV3 upload credentials. Use a disposable camera and save important clips first.

## Regression coverage

| Former beta blocker | Required behavior |
|---|---|
| `patch.install` | Verify exact package identity and every SHA-256 digest. Match 31 sites in four baseline modules or 14 sites in four beta modules. Only 8 of the original 20 sites match the beta. Replay previously patched states in both lanes. |
| `camera.motion` | Hide the extra motion tile by default while preserving the controller's motion service and HKSV triggers. |
| `camera.light-opt-in` | Remove a cached light service when disabled while retaining the camera. Check both controls against saved per-device settings. |
| `camera.events` | Forward camera events to the media helper and stop it during teardown. |
| `stream.publisher` | Publish video and optional audio to the same local MediaMTX path using 0.4.4 pipes or beta.27's session-owned loopback RTSP input. |

- `stream.recording-window` checks that a new HKSV recording cannot replay a previous buffering period or a disabled interval retained by a live viewer. It checks separate audio and video boundaries, repeated enable and uninterrupted viewing. It does not simulate Apple closing an existing recording.
- `stream.admission` and `recording.admission` verify that offline, disabled, migrating or retrying cameras leave startup capacity available for other cameras. The two-second spacing and memory threshold still apply.
- `stream.replacement` exercises publisher demand across a protocol change. `stream.dispatch` uses the actual HomeKitDevice dispatcher, camera and Streamer with synthetic transports. It checks live view, recording, buffering and local publishing after migration, including a start queued behind a protocol switch.
- `stream.mute` checks the microphone switch on the shared source. On 0.4.4 it inspects live, recording and local publisher pipes for queued, muted, delayed and fresh audio. PCM receives zero-valued samples and 48 kHz mono AAC uses the transport’s blank frame. Unsupported formats drop muted audio. A camera whose audio clock paused while muted is heard again within five seconds. The beta check verifies that its native transport rejects muted packets before the RTP muxer. These tests cannot recall bytes already handed to a player or verify camera timestamp accuracy.
- `stream.recovery` checks failed publishers, late starts and mute or privacy changes during a delayed recorder response. Independent HKSV buffering must continue. A retired callback must leave the new publisher alone.
- `stream.events` checks reclassification during delivery, retries, duplicate suppression, the 100-row limit and teardown. `stream.episodes` follows distinct doorbell presses with the same track ID through the recorder.
- `stream.dispatch` also covers a failed event delivery followed by identical upstream polls. The adapter retries on registration for up to 30 seconds. `recording.event-retry` checks that a slow admission and its revision produce one job and that queued revisions respect an intervening opt-out.
- `recording.resume` restarts the recorder in the middle of a capture and checks that the saved segments become a playable clip. Header-only fragments must stay pending instead of publishing a streamless MP4.
- `recording.catalog` checks updates during a save and recovery after a write failure. `recording.pressure` checks that authorized jobs copy finished segments before cleanup. `recording.publisher-timeout` checks the last buffered segment after a publisher disappears and the return to continuous recording after it reconnects.
- `recording.revocation` checks that changes to recording permissions retire incompatible jobs while preserving completed parts. `recording.mp4` decodes a recording after a failed remux and a corrupt middle segment, keeps the readable segments when one stays damaged, accepts late frame bursts, plus a shortened recording after the next segment exceeds the clip limit. It also checks that corrupt storage totals cannot cause automatic cleanup to remove a valid clip.
- `rtsps.reconfigure` checks that a settings save revokes reader access even when maintenance stalls or fails. `rtsps.demand` runs the demand worker and IPC handler with synthetic process and socket boundaries. It checks worker overlap, expiry and stale requests after MediaMTX exits or export is disabled. `pairing.scope` checks that a restore clears stale destination sessions and recovery codes.
- `stream.episodes` checks that revisions of a tracked episode retain their first delivery time. It covers failed and acknowledged deliveries, recording opt-out and re-enablement, and a recorder restart. The recovery tests also stall the settings write and simulate a failed checkpoint.

From the repository root, run `node --test tests/media-recovery.mjs tests/backup.mjs` and `python3 -B tests/update.py` for additional fault injection against the checkout. These checks exercise concurrent deletion, a Linux file lock shared by maintenance operations, service failures and interrupted rollback. They use disposable files and simulate the service manager and separate filesystems. Actual power loss requires hardware testing.

The separate `npm run test:policy` suite downloads both published packages and checks a round trip through the same backup root. The 0.4.4 camera now forwards commands to its current Streamer, as beta.27 already does. The matching 0.4.4 Streamer patch removes per-instance registrations that outlive a protocol change. For rollback, restore the application and its matching plugin tree together before restarting Homebridge. Replacing only one module can leave duplicate or missing handlers.

## Test boundaries

- **Policy and portal.** Run the actual patcher against a disposable dist layout. Exercise replay, media enablement, corrupt source/backup refusal, syntax and unchanged baseline recording code. The real portal inventory saves and reloads opt-ins, rejects ambiguous edits and protects an existing account from SDM setup. The Homebridge API and restart are in-memory doubles.
- **Camera and HKSV.** Execute tagged camera, floodlight and standard recording delegate bodies with injected HAP, cloud and transport doubles. Validate H.264 negotiation, doorbell controller selection, motion cooldown, settings, snapshots, transfer and teardown. FFmpeg produces synthetic fragmented video. ffprobe verifies 124 decoded frames after delegate delivery. This omits Apple upload, live devices, actual Homebridge registration and two-way audio. The separate HKSV3 preview above covers controller behavior only.
- **Media boundary.** Exercise each upstream Streamer, timeline and transport base against an in-memory camera. Stub beta's socket-backed RTP endpoint. Run Starnest CameraMedia with IPC and publisher spies. Inspect launch arguments, pass sentinel bytes through the legacy pipes and track the beta FFmpeg process handle through termination. Test event mapping, shared viewer/recording demand and independent shutdown.
- **Recorder and RTSPS.** Run Starnest MediaEngine with temporary files, controlled storage/memory, synthetic interfaces and a MediaMTX double. Decode a remuxed H.264/AAC clip and verify previews, event timing, retention, fail-closed settings, demand and restart. Inspect generated listener, credential and permission policy. A real in-memory TLS handshake sends RTSP OPTIONS and rejects untrusted or wrong-host certificates. No MediaMTX process, network authentication, NVR playback or encrypted volume is tested.
- **Pairing.** Call both pinned HomeKitDevice UUID generators with a deterministic HAP stub. Check the exact input seed and portal/media identity. Exercise the real encrypted backup and restore functions with synthetic tar data for main and child pairing records, cached IDs, credentials, overrides, passkeys and portal TLS. Corrupt backups and incomplete configuration must fail. This checks stored identity, not an Apple pairing handshake, room or automation continuity.

## Isolation and maintenance

The preparer reads five commit archives from GitHub, selects only locked files and checks every digest before writing the cache. The manifest maps both HomeKitDevice submodules to their actual revisions. It includes upstream license files. No fetched install script runs. The runner checks the manifest and all input bytes before importing any fixture. It creates separate temporary roots and workers per version, drops inherited child environment settings, blocks network sockets with an inherited seccomp filter and restricts Node filesystem permissions to the lane. No service CLI runs. The guard limits child commands and records blocked attempts. In Node permission mode the test filesystem shim omits flush and uses a recursive copy restricted to regular fixture files and directories. Power-loss durability is outside this test.

This is an accidental-access guard for reviewed code. It is not a sandbox for arbitrary untrusted programs. Do not supply production archives, keys or configuration. Use a separate authorized lab for camera sign-in, event renewal, actual HKSV playback, encrypted storage, simultaneous RTSPS readers and an Apple Home restore rehearsal.

## Updating the snapshot

1. Keep 0.4.4 as the baseline. Review the candidate source, submodule revisions, package engines, configuration parser, camera lifecycle, FFmpeg and Streamer contracts. Give a supported version its own exact hashes and edit sites. Never refresh hashes just to accept an unknown file.
2. Commit the Starnest runtime changes first. In `sources.lock.json` set the Starnest commit and URL to that reachable commit. Update the source description and SHA-256 of each changed input. Repeat for any reviewed upstream change. Recompute `sha256sum sources.lock.json` and update `LOCK_SHA` in `run.py`.
3. Remove the ignored `sources.zip` and repeat the commands above. CI compares the frozen patcher, portal device controller, media adapter, recorder, demand worker, IPC server and restore script byte-for-byte with the checkout. Commit the lock, runner and tests together. Preserve the source commit when integrating the branch.
4. Review `tests/expected.json` alongside the assertions. Re-run the negative controls and both lanes. An isolated beta deployment still requires a disposable system with Homebridge 2.6.x or compatible 2.x, a supported Node version, a verified FFmpeg build and a separate test household. Keep household configuration, pairing state and recordings out of this lab.
