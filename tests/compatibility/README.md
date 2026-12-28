# Starnest camera compatibility lab

<<<<<<< HEAD
Use this lab to exercise the same Starnest camera policy against Accfactory 0.4.4 and 1.0.0-beta.27. It compares **frozen sources**, including [the Starnest camera and restore code](https://github.com/Golps/StarnestHub/tree/4951a223ab423b6b00bb9a2179d27317de323062) based on 1.2.4. Released 1.2.4 predates these changes. The installer still selects 0.4.4. The lab never installs a plugin, boots Homebridge, accepts household data or changes a hub. Use an ordinary account on a disposable Linux development machine.
=======
Use this lab to exercise the same Starnest camera policy against Accfactory 0.4.4 and 1.0.0-beta.27. It compares **frozen sources**, including [the Starnest camera and restore code](https://github.com/Golps/StarnestHub/tree/a61f301c3d0e6d69766d63e5884eb56c0fd84df7) of 1.2.5. The installer still selects 0.4.4. The lab never installs a plugin, boots Homebridge, accepts household data or changes a hub. Use an ordinary account on a disposable Linux development machine.
>>>>>>> origin/main

## Run

Start in this directory. The standalone bundle includes the source cache. For a Git checkout, run the first command once with internet access. The other commands work offline.

```sh
python3 -I prepare.py
python3 -I selftest.py -v
python3 -I run.py --strict
python3 -I run.py --json > results.json
```

Use Linux with Python 3.10+, libseccomp.so.2, Node 24 (tested), GNU tar, gzip, OpenSSL 3, FFmpeg and ffprobe. The runner also accepts Node 22.20+ on 22.x or 26.x. It finds Node on PATH and resolves child tools from /usr/bin and /bin. Media fixtures require lavfi, libx264, AAC and MP4 support. No pip or npm installation is needed. Host FFmpeg is a fixture generator and decoder. A passing lab does not certify a production FFmpeg build, Homebridge 2.6.0 or its HAP version.

Both lanes must pass all 58 checks. Use `--only baseline` or `--only beta` to diagnose one lane. The default and `--strict` gates both reject failures, skipped cases, blockers, unexpected passes, duplicate or missing checks and source drift. JSON includes commit IDs, runtime versions, full patch hashes and matching edit counts. A green matrix does not qualify a beta for deployment.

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
- **Camera and HKSV.** Execute tagged camera, floodlight and standard recording delegate bodies with injected HAP, cloud and transport doubles. Validate H.264 negotiation, doorbell controller selection, motion cooldown, settings, snapshots, transfer and teardown. FFmpeg produces synthetic fragmented video. ffprobe verifies 124 decoded frames after delegate delivery. This omits Apple upload, live devices, actual Homebridge registration, two-way audio and experimental HKSV3.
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
