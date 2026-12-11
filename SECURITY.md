# Security and release status

Starnest runs on a trusted home LAN. The portal can control cameras and issue HomeKit pairing information. Scope network access accordingly, use the trusted local HTTPS name, enroll a second owner passkey, and keep the recovery material offline. [Owner recovery and camera storage](docs/security.md)

## Runtime dependency verification

The 0.6.0 installer resolved 15 npm advisory-affected entries. A clean Linux ARM resolution and an upgrade from the old package set both reported **zero known npm vulnerabilities** for the reviewed candidate on December 10, 2026. Those results cover the plugin dependency graph. The operating system, Homebridge apt package and native codecs have separate update and verification requirements.

| Component | Installed dependency |
|---|---|
| Google device discovery and OAuth | `@googleapis/smartdevicemanagement@12.0.1` |
| Google event delivery | `@google-cloud/pubsub@6.5.0`, resolving `protobufjs@7.6.6` |
| Existing Accfactory integration | Its compatible `protobufjs@8.8.1` |
| Google WebRTC | `werift@0.29.3` |
| FFmpeg installer | One `ffmpeg-for-homebridge@2.2.2` with `tar@8.1.7` |

The installer verifies the complete upstream package archives before applying the Starnest changes. It removes the unused `ip` dependency from the SDM package and includes reviewed npm shrinkwrap files for the two adapted packages. The changes keep existing platform names and account fields.

## Hardware validation

- **Hardware acceptance.** Exercise a clean install on a spare hub for each advertised Linux CPU target, authorize a dedicated test household, pair a camera, observe a fresh snapshot and an actual recording in Apple Home, then verify recovery after a network interruption and reboot. A successful simulated OAuth exchange does not exercise these paths.

## Reproduce the dependency check

From a source checkout, use Node 22, npm and Python 3:

```sh
npm test
npm run test:policy
npm run test:runtime
```

The runtime check creates a fresh temporary npm prefix, runs the same package preparation and installation as the appliance, audits production dependencies and exercises the installed plugin. Public package downloads and npm advisories require internet access. OAuth, device discovery, camera commands, streaming Pub/Sub and WebRTC checks use loopback fixtures. Install hooks are disabled for this cross-platform test. Check native FFmpeg and Apple Home on the target device before deploying a release.

## Reporting a security problem

Contact a repository maintainer privately. If GitHub shows **Security → Report a vulnerability**, use that private form. Include the Starnest revision, affected component, observed behavior and a minimal description using synthetic devices. Keep recordings, real device names, setup codes, OAuth return addresses, raw logs, browser sessions and configuration backups out of reports. [GitHub private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)

## Reviewing a build

Run the tests listed in the README and verify the signed archive with a previously trusted public key. Production files are enumerated in `scripts/release-inputs.txt`. Review each addition there along with the actual packaged bytes. Check both licenses and privacy for artwork and documentation images. A change of repository visibility also exposes reachable historical commits, tagged content and previous bundled assets.
