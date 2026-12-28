# Starnest 1.2.1 camera compatibility lab

Use this lab to exercise the same Starnest camera policy against Accfactory 0.4.4 and 1.0.0-beta.27. It compares **frozen sources**, including [the Starnest camera and restore code](https://github.com/Golps/StarnestHub/tree/72812e6aa8a767d68e85a9ba73eb6dacfa0831e3) based on 1.2.1. Released 1.2.1 predates these changes. The installer still selects 0.4.4. The lab never installs a plugin, boots Homebridge, accepts household data or changes a hub. Use an ordinary account on a disposable Linux development machine.

## Run

Start in this directory. The standalone bundle includes the source cache. For a Git checkout, run the first command once with internet access. The other commands work offline.

```sh
python3 -I prepare.py
python3 -I selftest.py -v
python3 -I run.py --strict
python3 -I run.py --json > results.json
```

Use Linux with Python 3.10+, libseccomp.so.2, Node 24 (tested), GNU tar, gzip, OpenSSL 3, FFmpeg and ffprobe. The runner also accepts Node 22.20+ on 22.x or 26.x. It finds Node on PATH and resolves child tools from /usr/bin and /bin. Media fixtures require lavfi, libx264, AAC and MP4 support. No pip or npm installation is needed. Host FFmpeg is a fixture generator and decoder. A passing lab does not certify a production FFmpeg build, Homebridge 2.6.0 or its HAP version.

Both lanes must pass all 45 checks. Use `--only baseline` or `--only beta` to diagnose one lane. The default and `--strict` gates both reject failures, skipped cases, blockers, unexpected passes, duplicate or missing checks and source drift. JSON includes commit IDs, runtime versions, full patch hashes and matching edit counts. A green matrix does not qualify a beta for deployment.

## Regression coverage

| Former beta blocker | Required behavior |
|---|---|
| `patch.install` | Verify exact package identity and three SHA-256 digests. Match all 20 baseline or 10 beta sites. The lab still checks that only 8 of 20 legacy sites match the beta. Replay previously patched states in both lanes. |
| `camera.motion` | Hide the extra motion tile by default while preserving the controller's motion service and HKSV triggers. |
| `camera.light-opt-in` | Remove a cached light service when disabled while retaining the camera. Check both controls against saved per-device settings. |
| `camera.events` | Forward camera events to the media helper and stop it during teardown. |
| `stream.publisher` | Publish video and optional audio to the same local MediaMTX path using 0.4.4 pipes or beta.27's session-owned loopback RTSP input. |

`stream.replacement` exercises publisher-only demand across a protocol change. `stream.recovery` checks retry after a failed publisher, independent HKSV buffering, mute and privacy changes. A retired beta callback must not close its replacement. `stream.events` holds a recorder request open during reclassification and checks retries, duplicate suppression, the 100-row limit and teardown. `recording.mp4` reopens the generated clip a second time after corrupting its reported storage total and checks that automatic cleanup preserves it.

From the repository root, run `node --test tests/media-recovery.mjs tests/backup.mjs` for additional fault injection against the checkout. These tests interrupt publication, deletion and restore operations using disposable files and mock the service manager. They do not simulate abrupt loss of power.

The separate `npm run test:policy` suite downloads both published packages and checks a round trip through the same backup root.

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
3. Remove the ignored `sources.zip` and repeat the commands above. CI compares the frozen patcher, media adapter, recorder and restore script byte-for-byte with the checkout. Commit the lock, runner and tests together. Preserve the source commit when integrating the branch.
4. Review `tests/expected.json` alongside the assertions. Re-run the negative controls and both lanes. An isolated beta deployment still requires a disposable system with Homebridge 2.6.x or compatible 2.x, a supported Node version, a verified FFmpeg build and a separate test household. Keep household configuration, pairing state and recordings out of this lab.
