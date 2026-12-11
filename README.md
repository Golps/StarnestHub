# Starnest Community Edition

Bring supported Google Nest cameras, doorbells and thermostats into Apple Home on a Raspberry Pi, Orange Pi, or compatible Debian-based Linux computer. Starnest runs Homebridge and a local administration portal on your home network. Each household owns its Google connection and Apple Home pairing.

[Check your hardware](#hardware-and-operating-system) · [Install on a fresh Pi](#install-on-a-fresh-pi) · [Connect Google](docs/installation.md#connect-google-device-access) · [Device support](#supported-devices) · [Download and verify](#download-and-verify)

![Starnest dashboard showing a wired Nest Doorbell, Nest Cam with floodlight, and fourth-generation Nest Learning Thermostat beside their Apple Home switches](https://raw.githubusercontent.com/Golps/StarnestHub/main/docs/assets/dashboard.png)

## Why Starnest exists

Starling Home Hub showed how well a dedicated bridge could fit into a home: pair it once, then use the devices in Apple Home. That experience is the design goal for Starnest. This independent implementation uses Homebridge and published integrations. Starling's firmware, account service, and support are separate. [Starling Home Hub](https://www.starlinghome.io/)

Starnest gives a self-hoster control over the software on the card. You can inspect the recovery rules after an outage, verify the signature before an upgrade, and administer the hub locally with a passkey. The trade-off is setup and maintenance: you install Linux, configure Google's project and permissions, and keep your own recovery credentials. End-to-end reliability and camera response time have not been benchmarked against Starling.

**Community release 0.7.2** limits external feeds to the cameras you select, protects the last working sign-in method, and improves recording recovery, library browsing and bridge stability. The release signing key changed with 0.7.2. Existing hubs can keep running. Read the [one-time signing key transition](docs/installation.md#signing-key-transition-for-072) before updating.

**Community release 0.7.1** isolates Homebridge during initial setup, checks each required service individually, and lets the watchdog restart a stopped bridge when Google is unreachable. [Read the audit results](#release-audit)

## Install on a fresh Pi

Boot a supported Raspberry Pi with Raspberry Pi OS Lite. From the computer you’ll use for portal setup, connect directly to the Pi with IPv4 SSH (`ssh -4 YOUR_USER@PI_IPV4`). **Run this command in the Pi’s home directory.** If you’re at the Pi’s own keyboard, run it there and enter the setup computer’s LAN IPv4 address when asked.

```sh
curl -fsSLo pi https://raw.githubusercontent.com/Golps/StarnestHub/main/install && sh pi
```

The command downloads the launcher from GitHub over HTTPS and saves it as `pi`. It checks the pinned installer’s SHA-256 before the installer requests sudo. The installer checks the 0.7.2 bundle’s SHA-256 and Ed25519 signature before installing it, then confirms the HTTPS portal responds. To resume an interrupted install, run `sh pi` again from that folder.

Open **https://starnest.local** on the setup computer. Match the portal certificate to the fingerprint printed in the terminal and trust it for HTTPS. Choose **Set up with a passkey**, then **Connect account**. [Certificate trust, Google setup and Apple Home pairing](docs/installation.md#first-connection)

## Download and verify

For a manual install, download all three files from the same 0.7.2 release folder. Save them together under the original filenames. Leave the archive compressed. The signed files also appear in the [repository release directory](release/).

[Signed bundle (.tar.gz)](https://raw.githubusercontent.com/Golps/StarnestHub/main/release/starnest.tar.gz) · [SHA-256 checksum](https://raw.githubusercontent.com/Golps/StarnestHub/main/release/starnest.sha256) · [Ed25519 signature](https://raw.githubusercontent.com/Golps/StarnestHub/main/release/starnest.sig)

**1. Check the download.** Open a terminal in that folder and run the command for your system.

| System | Command |
|---|---|
| macOS | `shasum -a 256 -c starnest.sha256` |
| Linux | `sha256sum -c starnest.sha256` |

A match prints `starnest.tar.gz: OK`.

**2. Verify the release signature.** Run `node --version` on the setup computer. If it is missing or older than version 22, install [Node.js LTS](https://nodejs.org/en/download) there. For a first installation, obtain a trusted copy of the [verifier](scripts/verify-release.mjs) and confirm the [release public key](security/release-signing.pub) through an independent trusted channel. On each GitHub file page, use **Download raw file** to save the file. Place the verified copies in the download folder as `verify-release.mjs` and `trusted-release-signing.pub`. Before upgrading from 0.7.1 or earlier, follow the [one-time key transition](docs/installation.md#signing-key-transition-for-072). Later updates use the [installed verifier and trusted key](docs/installation.md#verify-updates).

```sh
node verify-release.mjs starnest.tar.gz starnest.sig trusted-release-signing.pub
```

A valid signature prints `Release signature verified against the trusted key.` After both checks pass, follow the [manual installation steps](docs/installation.md#manual-installation) on a prepared Pi.

## Choose your starting point

| Your situation | Where to start |
|---|---|
| New household, supported board | Follow the [fresh Pi walkthrough](docs/installation.md#before-installing), link Google Device Access, then pair the bridge in Apple Home. |
| Existing Starnest hub with a working Nest connection | Use the [update instructions](docs/installation.md#verify-updates). Keep the original account and pairing state. |
| Looking for local recording or an NVR feed | Check the integration table below before buying hardware or registering with Google. |
| Repurposing a Pi or a mini PC | Check the CPU and OS in the [hardware table](#hardware-and-operating-system), then follow the same installation steps. |
| Want to contribute | Start with [development and verification](#develop-and-verify). Use synthetic devices and scrub diagnostics before sharing them. |

| Capability | New Google Device Access setup | Existing Accfactory connection |
|---|---|---|
| Authorize devices | Select supported devices in Google's permission screen | Keep the existing connection and use per-device dashboard switches |
| Apple Home pairing | Local QR or numeric code | Local QR or numeric code |
| Camera live view and Secure Video | Model, event delivery and Apple Home configuration determine availability | Uses the existing camera integration and Apple Home configuration |
| Local recordings and RTSPS feeds | Unavailable on this integration | Optional encrypted storage, activity filters, playback and recorder feeds |
| Local administration | Owner passkeys, recovery and bridge status | Same |

## Hardware and operating system

For a new Raspberry Pi installation, choose **Raspberry Pi OS Lite (64-bit)** when Raspberry Pi Imager offers it for your model. Boot the OS, connect the Pi to your home network, then install Starnest. Ethernet and Wi-Fi require local IPv4 connectivity and multicast access for Apple Home discovery.

| Hardware | Starnest installation target |
|---|---|
| Pi Zero 2 W, Pi 3, 4 and 5 families, Pi 400/500 series, Compute Module 3/4/5 families | ARM64 Linux. Compatible boards can also use a 32-bit ARMv7 userspace. |
| Pi 2 Model B | ARMv7 Raspberry Pi OS Lite across revisions. |
| Orange Pi Zero H3 and compatible ARM boards | A board-specific Debian or Armbian image with ARMv7 hard-float or ARM64 userspace and systemd. The H3 was the original appliance. |
| 64-bit Intel or AMD mini PC | Debian or Ubuntu Server with amd64 userspace and systemd. |
| Pi 1, original Pi Zero/Zero W/WH, original Compute Module | ARMv6, which the required Homebridge and camera binaries do not support. Pico boards are microcontrollers and cannot run this Linux appliance. |

Starnest installs onto the running OS. Use microSD, USB storage, eMMC or NVMe as supported by your board and its boot firmware. Only optional local recording needs a recording vault. The [release audit](#release-audit) describes the checks for each architecture. [Raspberry Pi OS and Imager](https://www.raspberrypi.com/documentation/computers/os.html) · [Homebridge package architectures](https://github.com/homebridge/homebridge-apt-pkg)

From a source checkout on the target machine, run `python3 scripts/check-platform.py` to check the installer target. It requires no administrator privileges and makes no changes.

## Supported devices

Google Device Access covers supported Nest thermostats, doorbells, cameras (including the floodlight camera) and the Nest Hub Max camera. Google lists the available streams, images and event types [by model](https://developers.google.com/nest/device-access/supported-devices). Select the devices you authorize in Google’s permission screen.

Existing Accfactory installations also have their own device catalog:

**Cameras · Doorbells · Nest Hub Max camera · Thermostats · Temperature sensors · Protect alarms · Heat Links · Nest × Yale locks**

Virtual Home/Away and weather accessories are also represented. Coverage is determined by the integration and Google’s services; Starnest does not import every device in Google Home. An image in the catalog is not a guarantee that a discontinued device can still connect. The [device catalog](portal/device-catalog.json) lists model aliases and their product images.

### Device thumbnails

Each of the 28 physical models in the catalog has a fixed Google photo. The first time a model appears, the hub downloads its photo over HTTPS, checks its SHA-256 fingerprint and saves it locally. A model-specific crop and transparent outline show just the product. The browser contacts only the hub. This also works after a reboot or an internet outage once the photo is cached.

If a new model is unrecognized or Google changes a source before its first download, the portal shows a neutral placeholder beside the model name. Device controls stay available. Home presence and Weather use artwork included with Starnest.

### HomeKit Secure Video

The Device Access plugin uses Google motion events to trigger Apple Home recording. An event can end before Apple’s home hub receives the stream. Transcoding is demanding on a 512 MB board. Its Apple Home thumbnails depend on event images and may show a placeholder between events. Existing Accfactory connections retain their original snapshot and motion handling. [SDM plugin camera behavior](https://github.com/potmat/homebridge-google-nest-sdm#homekit-secure-video)

**Live video and event recording still require end-to-end validation on the target installation.** Enable **Stream & Allow Recording** in Apple Home and verify an actual motion-triggered recording. A compatible Apple home hub and an appropriate iCloud+ plan are required.

## Get started

1. Boot an appropriate Linux image on the supported board and configure local SSH access.
2. Run the [fresh-install command](#install-on-a-fresh-pi) on the Pi.
3. Open the hub’s local HTTPS address and set up an owner passkey.
4. Choose **Connect account** and follow the Google Device Access steps below.
5. Pair in Apple Home using the QR code or setup code.
6. Manage the devices shared with your hub in [Google Partner Connections](https://nestservices.google.com/partnerconnections). Restart the bridge after changing the device selection.

The [installation guide](docs/installation.md) includes OS selection, a read-only platform check and commands for a fresh hub.

### Google account connection

1. Register your personal Google account for Device Access. Google charges **US$5 once per registering account**. One person does this for a household. The fee is non-refundable and the project stays associated with that account.
2. Create your Google Cloud OAuth client, Device Access project and Pub/Sub pull subscription. The [installation walkthrough](docs/installation.md#connect-google-device-access) lists the exact settings. Google Cloud event usage is billed separately under its Pub/Sub pricing.
3. Enter those project details in your local portal. Open Google authorization, select your home and devices, then paste Google’s return address into the portal. The hub exchanges the single-use code with Google and checks device discovery and the subscription before saving. Restart the bridge and pair it with Apple Home.
4. To reconnect the same SDM hub, use **Manage connection**. To revoke access, unlink the project in Google Partner Connections. Project secrets belong on the installing household’s hub. Keep Homebridge configuration backups private.

<details><summary>Preview the local Device Access setup</summary>

<img src="docs/assets/device-access.png" width="350" alt="Device Access setup with empty project fields">

</details>

Existing Nest connections continue to use their saved configuration. The portal protects them from replacement by the new setup flow.

## Owner sign-in and recording privacy

One owner sign-in unlocks both administration and recordings. iCloud, Google, and hardware-key enrollment start off; no hosted Starnest account is needed. Enabling a passkey requires sign-in for the whole dashboard. Before a passkey is enabled, an optional open dashboard does not grant video or management access. After testing enrolled keys, password fallback can be disabled for passkey-only owner access. See [security and encryption boundaries](docs/security.md).

<p align="center"><img src="docs/assets/video-settings.png" width="360" alt="Local recording storage and retention settings"> <img src="docs/assets/owner-security.png" width="360" alt="Local owner sign-in methods and passkey security controls"></p>

*All screenshots use demonstration devices and synthetic sign-in settings. They contain no real account information or passkeys.*

## Camera performance

The Accfactory camera policy uses shared requests for simultaneous snapshots, up to 500 ms of reuse, a 4 MiB image-cache limit, and cancellation at the existing seven-second deadline. Failed snapshots can retry immediately; late results cannot replace newer images. Nothing is written to disk or sent to a separate image service.

Live-view H.264 input inspection is bounded to 128 KiB and one second. On the original Orange Pi Zero H3, a synthetic video-only startup test produced its first output in 1.2 seconds versus 3.3 seconds with the previous defaults. This is a pipeline measurement, not an end-to-end Apple Home guarantee. HKSV recording, audio encoding, pre-roll and reconnect logic remain unchanged. Apple controls when its Home app requests thumbnails; Google and camera wake-up still affect freshness.

Both camera policies validate the pinned source and preserve originals on the appliance. Reinstallers reapply them together. See [performance verification](docs/performance.md).

## Local recording and RTSP

Open **Settings → Recording & RTSP settings**. Both feature masters are off initially. Choose cameras, recording mode, and activity categories, then save. **Automatically overwrite oldest clips** starts on; turning it off preserves existing clips and pauses recording when space runs low. The default video budget is 220 GB. Vaults reserve 10–220 GB at provisioning (default 220 GB); filesystem overhead and a 5 GB free-space buffer inside the vault reduce usable clip capacity.

Video remains H.264 without another video encoding pass; supported audio becomes AAC. Selected activity uses a short memory buffer before saving an event clip. Up-to-eight-second silent MP4 previews make events easy to scan without changing the original recording. Only visible previews play, at most two at once; reduced-motion preferences are respected.

Recording uses the existing Nest camera connection and still needs internet access. Category availability varies by camera and Google service; classification delays can shorten pre-roll. The small ARMv7 hub has memory guards and cannot promise simultaneous recording from every camera. Keep local recording selective, or use an external RTSP recorder for larger installations. Read [recording and RTSP operation](docs/recording.md).

<p align="center"><img src="docs/assets/recordings.png" width="390" alt="Starnest recording library with demonstration clips and activity categories"></p>

*The recording library is shown with an empty demonstration collection.*

## Current build

| Component | Version |
|---|---|
| Starnest source and bundle | **0.7.2** |
| Google Nest SDM for Homebridge | **1.1.25-starnest.1** |
| Homebridge’s bundled Node.js | **22** on ARMv7; **22, 24 or 26** on ARM64 and amd64 |
| Nest Accfactory | **0.4.4** |
| FFmpeg for Homebridge | **2.2.2** |
| MediaMTX | **1.21.3** |
| Passkey verifier | **14.0.3** |
| QR encoder | **1.4.4** |

The bundle contains the Starnest application, assets, installers, service definitions, and documentation for an existing Linux system. The [file manifest](release/release.json) lists each packaged file and its SHA-256 digest.

## Release audit

Version 0.7.1 was audited using two disposable Debian 13 ARM64 virtual machines and synthetic camera data.

| Area | Verified result |
|---|---|
| Installation and access | During fresh setup, Homebridge could listen only inside its private network namespace. After setup, its administration interface listened on loopback. The HTTPS portal accepted first-owner setup and authenticated dashboard access. A signed-out request for recordings returned HTTP 423 (Locked). |
| Bridge recovery | After Homebridge was deliberately stopped, the watchdog started it again in about three minutes. The portal returned to healthy status. A separate automated test covered a stopped bridge during a Google outage. |
| Recording storage | A 10 GB LUKS2 recording vault unlocked automatically after a guest shutdown and restart. Its test file survived, and the HTTPS portal responded again. |
| Camera and event handling | On ARM64, FFmpeg encoded H.264 video. The installed Google client refreshed a test credential, discovered a synthetic camera, and processed a Pub/Sub event. A loopback WebRTC test negotiated H.264 and Opus and delivered a video packet. |
| ARMv7 and x86-64 | Under QEMU emulation, FFmpeg encoded H.264 on each architecture and MediaMTX reported the expected version. Full installation was exercised on ARM64. |
| Tests and packaging | All 18 Node tests and all Python test scripts passed. All 87 installed production files matched the audited manifest. Rebuilding produced identical archive bytes, and the signature verified against a separately trusted public key. |

Field verification is still needed for physical Raspberry Pi installations, abrupt power loss on microSD, real Nest cameras and Apple Home pairing, motion-triggered HomeKit Secure Video, and multi-day reliability.

## Develop and verify

Requires Node.js 22 or newer, Python 3, and OpenSSL. The portal uses Node’s built-in server APIs and vendored QR and passkey verifiers; there is no application dependency-install step.

```sh
npm test
npm run test:policy
npm run test:runtime
python3 tests/fresh-install.py
python3 tests/platform-compatibility.py
python3 tests/connectivity.py
python3 tests/recovery-cli.py
python3 tests/release-inputs.py
npm run build
```

- **Tests** cover authentication, remembered sessions, local password-free mode, status handling, category selection, recording retention, byte-range playback, model-image mapping, QR generation, and per-device inclusion and options.
- **Policy tests** check both pinned plugins against published source, including the camera patches and removal of a diagnostic that could log Google credentials. They do not read a live account or require private snapshots.
- **Builds** select explicit production inputs and normalize archive timestamps and ownership for reproducible output.
- **Release verification** checks the detached signature. Compare two clean build checksums to verify reproducibility. Rebuilding removes the old signature; only a holder of the release signing key can sign new bytes.

## Project layout

```text
portal/       Server, dashboard, device catalog, and accessory images
scripts/      Runtime/portal installation, reviewed policies, and release build
runtime/      Shared camera media, event recording, retention, and snapshots
systemd/      Hardened portal and recording services
tests/        Current regression and policy tests
docs/         Installation, operation, and portal screenshots
security/     Public release verification identity only
release/      One current bundle, signature, checksum, and manifest
```

Credentials, private access material, temporary previews, and superseded builds are excluded from the release.

## Running a household hub

The hub runs the installed services from its local storage, including after a reboot. GitHub hosts source and installation downloads. Normal operation has no dependency on a Starnest GitHub repository. Nest device communication requires Google’s services.

The portal and Apple Home pairing details are local. Nest camera streams and events still depend on Google and internet connectivity. A passkey protects owner actions even when guests can see the overview. Recording storage can unlock unattended after a reboot. Anyone who takes both the recording storage and the hub’s automatic unlock key can recover the recordings. [Security and recovery](docs/security.md)

Removing and re-adding a camera may require choosing its room and recording settings again in Apple Home. Keep a private backup of pairing data before changing the installation. [Installation and upgrades](docs/installation.md#verify-updates)

## Automatic connection recovery

The hub samples Ethernet, its IPv4 route, DNS, Google HTTPS, Homebridge status, and new Nest sign-in errors about once a minute. It waits for four checks spanning at least three minutes before attempting a repair.

| What the hub sees | What it does |
|---|---|
| Ethernet cable disconnected | Waits for carrier and checks again when the link returns. |
| Missing route or failed router neighbour discovery | Asks the network manager to reconfigure Ethernet and renew DHCP. |
| Router reachable but Google name resolution fails | Clears the resolver cache and resets its learned server capabilities. |
| Google HTTPS unavailable | Keeps checking while the Nest integration retries. |
| Homebridge stopped, unresponsive, or repeatedly failing Google refresh on a working network | Starts or restarts the enabled bridge. An explicit sign-in rejection is logged as google-signin-needed and waits for the owner to reconnect. |

Network repair attempts have a 15-minute cooldown and a six-per-day limit per repair type. Bridge recovery has a one-hour cooldown and a two-per-day limit. Limits apply within the current boot. A bridge restart briefly interrupts accessories. A revoked Google session may need owner sign-in. The monitor runs on the hub and requires a functioning operating system.

The installer enables the timer. For an existing signed installation, run `sudo bash /opt/starnest/scripts/install-connectivity.sh` after installing the updated files. Inspect recent changes and recovery actions with `journalctl -u starnest-connectivity.service`. The monitor logs condition names and actions without account, camera or network identifiers.

## License and artwork

Starnest’s original code and interface symbols are covered by the [MIT License](LICENSE). Upstream components keep their own licenses and attribution. [Third-party notices](THIRD_PARTY_NOTICES.md)
