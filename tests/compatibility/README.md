# Starnest 1.2.1 camera compatibility lab

Use this lab to reproduce the upgrade boundary between Accfactory 0.4.4 and 1.0.0-beta.27. It compares **frozen sources**, including the actual 1.2.1 patch policy. The lab never installs a plugin, boots Homebridge, accepts household data or changes a hub. Use an ordinary account on a disposable Linux development machine.

## Run

Start in this directory. The standalone bundle includes the source cache. For a Git checkout, run the first command once with internet access. The other commands work offline.

```sh
python3 -I prepare.py
python3 -I selftest.py -v
python3 -I run.py
python3 -I run.py --json > results.json
```

Use Linux with Python 3.10+, libseccomp.so.2, Node 24 (tested), GNU tar, gzip, OpenSSL 3, FFmpeg and ffprobe. The runner also accepts Node 22.20+ on 22.x or 26.x. It finds Node on PATH and resolves child tools from /usr/bin and /bin. Media fixtures require lavfi, libx264, AAC and MP4 support. No pip or npm installation is needed. Host FFmpeg is a fixture generator and decoder. A passing lab does not certify a production FFmpeg build, Homebridge 2.6.0 or its HAP version.

| Command | Expected result |
|---|---|
| `python3 -I run.py --only baseline --strict` | 43 passes, exit 0 |
| `python3 -I run.py --only beta` | 37 passes and 5 known blockers, exit 0 |
| `python3 -I run.py --strict` | Both versions run. Known incompatibilities give exit 2. |
| `python3 -I run.py` | Exit 0 only for the reviewed outcomes. Use this to detect regressions. |

Exit 1 signals an unexpected failure, a changed blocker set, an unexpected pass, missing/duplicate checks, input drift or missing prerequisites. JSON includes individual checks, runtime versions, commit IDs, full patch hashes and matching edit counts. Setup errors before the matrix starts go to stderr. A successful default run means the incompatibilities were reproduced, **not** that beta.27 is safe to install.

## What to look for

| Beta blocker | Evidence |
|---|---|
| `patch.install` | Both patch modes reject the version without writing. All three SHA-256 digests differ. Only 8 of 20 original edit sites match. |
| `camera.motion` | The extra motion service is visible with the opt-in disabled. |
| `camera.light-opt-in` | A cached light remains exposed when the Starnest control is disabled. |
| `camera.events` | Stock beta does not attach Starnest's media event hook. |
| `stream.publisher` | The real beta Streamer returns a session handle. CameraMedia expects video/audio pipes and cannot feed either local recording or RTSPS. |

The baseline has one extra check for replay of earlier patch states. The beta stays pristine. After the expected refusal, separate probes ask what would happen if the current helper received the new API. No compatibility check bypasses the patcher's version or hash guards. Successful downstream recorder and TLS checks on the beta side are component tests independent of the blocked publisher.

## Test boundaries

- **Policy and portal.** Run the actual patcher against a disposable dist layout. Exercise replay, media enablement, corrupt source/backup refusal, syntax and unchanged baseline recording code. The real portal inventory saves and reloads opt-ins, rejects ambiguous edits and protects an existing account from SDM setup. The Homebridge API and restart are in-memory doubles.
- **Camera and HKSV.** Execute tagged camera, floodlight and standard recording delegate bodies with injected HAP, cloud and transport doubles. Validate H.264 negotiation, doorbell controller selection, motion cooldown, settings, snapshots, transfer and teardown. FFmpeg produces synthetic fragmented video. ffprobe verifies 124 decoded frames after delegate delivery. This omits Apple upload, live devices, actual Homebridge registration, two-way audio and experimental HKSV3.
- **Media boundary.** Exercise each upstream Streamer, timeline and transport base against an in-memory camera. Stub beta's socket-backed RTP endpoint. Run Starnest CameraMedia with IPC and publisher spies, inspect launch arguments and use sentinel bytes to test pipes. Test event mapping, shared viewer/recording demand and independent shutdown.
- **Recorder and RTSPS.** Run Starnest MediaEngine with temporary files, controlled storage/memory, synthetic interfaces and a MediaMTX double. Decode a remuxed H.264/AAC clip and verify previews, event timing, retention, fail-closed settings, demand and restart. Inspect generated listener, credential and permission policy. A real in-memory TLS handshake sends RTSP OPTIONS and rejects untrusted or wrong-host certificates. No MediaMTX process, network authentication, NVR playback or encrypted volume is tested.
- **Pairing.** Call both pinned HomeKitDevice UUID generators with a deterministic HAP stub. Check the exact input seed and portal/media identity. Exercise the real encrypted backup and restore functions with synthetic tar data for main and child pairing records, cached IDs, credentials, overrides, passkeys and portal TLS. Corrupt backups and incomplete configuration must fail. This checks stored identity, not an Apple pairing handshake, room or automation continuity.

## Isolation and maintenance

The preparer reads five commit archives from GitHub, selects only locked files and checks every digest before writing the cache. The manifest maps both HomeKitDevice submodules to their actual revisions. It includes upstream license files. No fetched install script runs. The runner checks the manifest and all input bytes before importing any fixture. It creates separate temporary roots and workers per version, drops inherited child environment settings, blocks network sockets with an inherited seccomp filter and restricts Node filesystem permissions to the lane. No service CLI runs. The guard limits child commands and records blocked attempts. In Node permission mode the test filesystem shim omits flush and uses a recursive copy restricted to regular fixture files and directories. Power-loss durability is outside this test.

This is an accidental-access guard for reviewed code. It is not a sandbox for arbitrary untrusted programs. Do not supply production archives, keys or configuration. Use a separate authorized lab for camera sign-in, event renewal, actual HKSV playback, encrypted storage, simultaneous RTSPS readers and an Apple Home restore rehearsal.

To compare a future release, retain this baseline. Review the candidate's source, submodule revisions, package engines and media call sites. Update the source manifest and its independently reviewed digest in run.py, then rebuild the ignored sources.zip cache. Review the exact expected assertions and tests/expected.json together. Never accept an arbitrary startup error as a known blocker. Run the negative controls, default matrix and strict gate. A historical run always uses the pinned Starnest source, so a working-tree change needs a separately reviewed source snapshot before these tests measure it.
