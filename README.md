# Starnest Community Edition

Starnest is an **open-source, self-hosted alternative to Starling Home Hub**. It uses Homebridge to bring supported Google Nest devices into Apple Home.

[Install](#install-on-a-fresh-pi) · [Hardware](#hardware-and-operating-system) · [Supported devices](#supported-devices) · [Set up Google](#google-account-connection) · [Update a hub](docs/installation.md#update-a-hub)

![Starnest overview showing the Nest account, local bridge, Apple Home pairing and three Nest accessories](docs/assets/dashboard.png)

## Coming from Starling Home Hub?

Starling [stopped selling its hub in September 2025](https://www.addtohomekit.com/blog/starling-home-hub/) and supports existing ones for as long as it can. Starnest is a way to keep Nest devices in Apple Home on hardware you can replace yourself.

[Starling Home Hub](https://support.starlinghome.io/hc/en-us/articles/4414981280407-How-do-I-set-up-Starling-Home-Hub) is a dedicated device that connects to your router over Ethernet. With Starnest, you install and maintain the bridge on [hardware you control](#hardware-and-operating-system), such as a Raspberry Pi. You can inspect or modify the [MIT-licensed code](LICENSE) and use the [local web dashboard](#use-the-dashboard-on-your-phone) to check bridge status, manage sign-in and pair with Apple Home.

Starnest is independent of Starling. Device and feature support differ, so [check your models](#supported-devices) before switching. New installations use [Google Device Access](#google-account-connection) and require Google authorization and an internet connection to Google’s cloud services.

## Install on a fresh Pi

The public installer installs [Starnest 1.0.0](https://github.com/Golps/StarnestHub/releases/tag/1.0.0) with the portal shown here.

Use a spare card with Raspberry Pi OS Lite and enable SSH in Raspberry Pi Imager. Keep your setup computer and Pi on the same home network. For a working Starnest hub, use the [update procedure](docs/installation.md#update-a-hub) to preserve your account and Apple Home pairing.

Connect from your setup computer with `ssh -4 YOUR_USER@PI_IPV4`. Run this command in your home directory on the Pi.

```sh
curl -fsSLo pi https://raw.githubusercontent.com/Golps/StarnestHub/main/install && sh pi
```

The installer checks the download and signature automatically using the included public key. If you’re using a keyboard attached to the Pi, enter the setup computer’s LAN IPv4 address when asked.

1. Open **https://starnest.local** on the setup computer. Match the certificate fingerprint against the one printed in the terminal before [trusting the certificate](docs/installation.md#first-connection).
2. Choose **Set up with a passkey** and follow the browser prompt. Keep access to the Pi over SSH for recovery.
3. Follow the Google guide, or select **Connect account** from the overview to start [Google Device Access](#google-account-connection). Google charges a one-time **$5** fee to register the account that creates the project.
4. Restart the bridge when prompted. Pair it once in Apple Home using the QR code or the eight-digit setup code.

[Start from a blank card](docs/installation.md#before-installing) · [Verify a manual download](#download-and-verify) · [Troubleshoot pairing](docs/installation.md#pair-and-select-devices)

## Choose your starting point

New installations use Google Device Access. If your hub already uses Nest Accfactory, keep its saved connection. Starnest prevents the new setup flow from overwriting it.

| Task | Google Device Access | Existing Accfactory connection |
|---|---|---|
| Choose accessories | Select your home and devices at Google | Use each accessory’s Apple Home switch |
| Add the bridge to Apple Home | Scan a QR code or enter a code | Keep the existing pairing when updating |
| Check camera video | Depends on model, event delivery and Apple Home settings | Uses the existing camera integration |
| Save clips locally or use an external recorder | Unavailable | Optional encrypted storage and RTSPS feeds |
| Manage the hub | Local portal and owner passkeys | Local portal and owner passkeys |

<details>
<summary>View the accessory switches on an existing Nest hub</summary>

![Existing Accfactory connection showing per-device Apple Home sharing controls](docs/assets/existing.png)

</details>

### Google account connection

Start with a supported Nest device that already works in Google Home. One person in the household registers the personal Google account that manages the home. [Google’s registration fee](https://developers.google.com/nest/device-access/get-started) is non-refundable and applies once per registering account. Google Cloud may charge separately for Pub/Sub usage.

The guide walks you through a Google Cloud project for sign-in and events, then a Device Access project that links your Nest home. Have those details already? Choose **I have my project details**. You can import the web client’s OAuth JSON file locally to fill in the client ID and secret.

![Google setup in Starnest showing the redirect address to copy into Google Cloud](docs/assets/device-access.png)

Choose **Continue to authorization** and open Google in the same browser. Select your home and devices, grant access, then copy the full address from the page Google sends you to. Paste it only into **Google return address** on your hub within 15 minutes. The address contains a one-time code.

Select **Verify and save connection**. Starnest checks device discovery and the pull subscription before saving. Check the device count, then choose **Restart bridge**. See [the full setup guide](docs/installation.md#connect-google-device-access) for exact settings and help with authorization errors.

### Use the dashboard on your phone

<img align="right" src="docs/assets/dashboard-mobile.png" alt="Mobile overview with bridge status, connection details and Nest accessories" width="242">

Open **https://starnest.local** on your home network. Verify the portal certificate on each new device before trusting it.

- **Bridge running** tells you that Homebridge is running. From 1.1.0, the overview also names lost internet, Google outages and expired Google access, and offers the next step. To check a device end to end, open it in Apple Home.
- **Settings** checks for updates, downloads an encrypted backup and shows how to [trust the hub on an iPhone](docs/installation.md#use-the-portal-on-an-iphone-or-ipad).
- **Apple Home** provides pairing details for the owner. Keep the setup code private.
- **Manage sharing at Google** opens your device permissions. After changing the selection, use **Settings → Restart bridge**.
- If Google rejects an existing Device Access sign-in, use **Settings → Nest connection → Reconnect Google**. To remove your grant, use [Partner Connections](https://nestservices.google.com/partnerconnections).

Removing and adding a camera again may require restoring its room and recording settings in Apple Home.

<br clear="right">

## Owner sign-in and recording privacy

One owner session covers administration, pairing details and the recording library. Register a second passkey or hardware key in **Settings → Sign-in &amp; recovery** and test it in a separate browser session. The browser or device controls where a passkey is saved.

| Sign in to the local portal | Manage owner access |
|---|---|
| ![Owner sign-in page](docs/assets/connection.png) | ![Owner sign-in methods and recovery options](docs/assets/owner-security.png) |

New hubs use a passkey. If you lose access, a trusted administrator can [create a one-time recovery code on the Pi](docs/security.md#sessions-and-fallback). There is no hosted password reset. Older installations can retain an administrator password as backup. Enabling a passkey requires sign-in for the whole portal. Even if a hub permits visitors to view its overview, only the owner can manage the hub or open recordings.

## Hardware and operating system

Use Raspberry Pi OS Lite (64-bit) where available for your model. Other boards need a compatible Debian-based OS with systemd. Apple Home discovery needs local IPv4 connectivity and multicast on your Ethernet or Wi-Fi network.

| Hardware | Installation target |
|---|---|
| Pi Zero 2 W, Pi 3, 4 and 5, Pi 400 and 500, Compute Module 3, 4 and 5 families | ARM64 Linux or compatible 32-bit ARMv7 userspace |
| Pi 2 Model B | ARMv7 Raspberry Pi OS Lite |
| Orange Pi Zero H3 and compatible ARM boards | Board-specific Debian or Armbian with ARMv7 hard-float or ARM64 userspace |
| 64-bit Intel or AMD mini PC | Debian or Ubuntu Server with amd64 userspace |
| Pi 1, original Pi Zero, Zero W, Zero WH, original Compute Module, Pico | Unsupported. Homebridge and the camera binaries require a newer CPU than ARMv6. Pico boards cannot run this Linux installation. |

Use microSD, USB, eMMC or NVMe storage supported by your board. From a source checkout, run `python3 scripts/check-platform.py` on the intended hub to check compatibility without changing it. See [Raspberry Pi Imager](https://www.raspberrypi.com/documentation/computers/getting-started.html) and [Homebridge packages](https://github.com/homebridge/homebridge-apt-pkg).

## Supported devices

Google Device Access supports selected Nest thermostats, doorbells, cameras including the floodlight model, and the Nest Hub Max camera. Check [Google’s model list](https://developers.google.com/nest/device-access/supported-devices) for supported streams, still images and events before registering.

Existing Accfactory hubs can also expose temperature sensors, Protect alarms, Heat Links, Nest × Yale locks, Home/Away and weather accessories. Support depends on the integration and Google’s services. A model appearing in the [catalog](portal/device-catalog.json) does not guarantee that Google will still connect it.

### Google’s changes on January 25, 2027

Google [retires the Nest app that day](https://developers.google.com/nest/device-access/release-notes) and moves its older cameras to WebRTC streaming. Still images and sound events stop for the migrated cameras. Check that your devices work in the Google Home app before that date. First and second generation Nest Learning Thermostats and Dropcam have already lost support. Hubs that use the Accfactory integration with a legacy Nest account may stop connecting when Google ends that access. Its developer [tracks the change here](https://github.com/n0rt0nthec4t/homebridge-nest-accfactory/issues/358).

### Device thumbnails

All 28 physical products in the [catalog](portal/device-catalog.json) have a Google product photo. The hub checks each file against its checksum and caches it locally. The browser requests the cutouts from your hub.

Starnest matches exact models automatically. When Google Device Access reports only a device type, sign in as the owner and select **Choose model** beside the accessory. Pick the matching photo and select **Save model**. Use **Change model** to update or clear it. This changes only the label and photo in Starnest.

<details>
<summary>See how to match a doorbell on mobile</summary>

<img src="docs/assets/model-selection.png" width="445" alt="Starnest model picker showing four generations and types of Nest Doorbell">

</details>

Screenshots throughout this guide show the portal running with synthetic household data and public product photographs. They include no personal sign-in information, camera footage or pairing codes.

### HomeKit Secure Video

For a supported camera, check live view in Apple Home first. With a compatible Apple home hub and iCloud+ plan, enable **Stream &amp; Allow Recording**, trigger motion and check the timeline. Google event delivery, camera startup and available CPU can affect whether a clip arrives in time. Some models may show a placeholder between events. See [the camera integration’s limitations](https://github.com/potmat/homebridge-google-nest-sdm#homekit-secure-video).

## Local recording and RTSP

Existing Accfactory hubs can use the [optional media service](docs/installation.md#recording-and-rtsp). Both local recording and external feeds start off. Open **Recordings → Recording settings** to select cameras. Choose **Done** in a camera’s options and **Save changes** to apply the settings.

| Select cameras | Find clips by camera and activity |
|---|---|
| ![Local recording settings with the available cameras](docs/assets/video-settings.png) | ![Recording library before the first clip is saved](docs/assets/recordings.png) |

Local recordings require a [provisioned encrypted vault](docs/installation.md#encrypted-recording-storage). Keep the independent recovery key and header backup separate from the hub. The automatic unlock key is on the system drive. Anyone with both that drive and the recording volume can recover the clips.

- The default vault is 220 GB. Allow for filesystem overhead and the 5 GB recording reserve when setting a clip budget.
- **Automatically overwrite oldest clips** starts on. Turn it off to preserve older clips and pause when space runs low.
- External recorders need RTSPS support and must trust the separate streaming certificate. Enable only the feeds you need.

Camera streams still need an internet connection. [Recording and playback](docs/recording.md) covers activity selection, previews, retention, exports and hardware limits.

## Download and verify

The fresh installer handles verification. For manual installation, download `starnest.tar.gz`, `starnest.sha256` and `starnest.sig` from the same [published release](https://github.com/Golps/StarnestHub/releases/latest). Save the files together under their original names and leave the archive compressed. If you’re updating a hub, use its [installed verifier and trusted key](docs/installation.md#update-a-hub).

**Check the archive.** Run the command for your system in the download folder.

| System | Command |
|---|---|
| macOS | `shasum -a 256 -c starnest.sha256` |
| Linux | `sha256sum -c starnest.sha256` |

Expect `starnest.tar.gz: OK`. Stop if the file is missing or the checksum fails.

**Verify the signature.** Use [Node.js 22 or newer](https://nodejs.org/en/download). Obtain a trusted copy of the [verifier](scripts/verify-release.mjs) and independently confirm the [release public key](security/release-signing.pub) through a trusted channel. Save these in the download folder as `verify-release.mjs` and `trusted-release-signing.pub`.

```sh
node verify-release.mjs starnest.tar.gz starnest.sig trusted-release-signing.pub
```

A successful check prints `Release signature verified against the trusted key.` Only continue to [manual installation](docs/installation.md#manual-installation) after both checks pass.

## Running a household hub

The portal, owner verification and pairing details stay on the home network. GitHub provides installation files. A working hub can restart without GitHub, but Nest devices and events depend on Google’s services. Never forward the portal, SSH or recorder ports to the internet. Keep [application state and backups](docs/installation.md#runtime-paths) private.

### Automatic connection recovery

The monitor checks the network, Homebridge and Google sign-in errors about once a minute. After four checks spanning at least three minutes it can attempt repairs. A disconnected cable or Google outage causes the hub to wait. Missing routes and DNS failures can trigger network repairs. A stopped bridge may restart even if Google is unavailable. Explicit sign-in rejection requires owner action.

Network repairs have a 15-minute cooldown and a six-per-day limit per type. Bridge restarts have an hour’s cooldown and a two-per-day limit. Limits reset on reboot. Inspect activity with `journalctl -u starnest-connectivity.service`. On older hubs, install the timer after updating the signed application with `sudo bash /opt/starnest/scripts/install-connectivity.sh`.

### Camera performance

Accfactory shares simultaneous snapshot requests and can reuse images for up to 500 ms. Its 4 MiB memory cache keeps snapshots off disk. Live video startup limits H.264 probing to 128 KiB and one second. Camera wake time, network conditions and Apple Home requests still affect what you see. See [performance checks](docs/performance.md).

## Current build

| Component | Version |
|---|---|
| Starnest source | **1.1.0** |
| Public installer | **1.0.0** |
| Google Nest SDM for Homebridge | 1.1.25-starnest.2 |
| Homebridge’s bundled Node.js | ARMv7 supports 22. ARM64 and amd64 support 22, 24 or 26. |
| Nest Accfactory | 0.4.4 |
| FFmpeg for Homebridge | 2.2.2 |
| MediaMTX | 1.21.3 |
| Passkey verifier | 14.0.3 |
| QR encoder | 1.4.4 |

## Develop and verify

Use Node.js 22 or newer, Python 3 and OpenSSL. The portal uses Node’s built-in server APIs and vendored QR and passkey libraries. Use synthetic devices and accounts for testing.

```sh
npm test
npm run test:policy
npm run test:runtime
npm run test:system
npm run build
```

To reproduce the screenshots, use an isolated checkout with Python 3.11 or later, Playwright for Python, Chrome or Chromium, Node.js and OpenSSL. Run `python3 tests/browser/capture.py ./portal-screens`. For a second browser engine, install Playwright’s WebKit and set `STARNEST_WEBKIT=1`. The tests use a local server and synthetic integrations. Fetching the verified model photos needs internet access or a prepared `STARNEST_PHOTOS` cache.

Policy and runtime checks need upstream packages. The [build script](scripts/build-release.py) uses [explicit inputs](scripts/release-inputs.txt) and normalizes timestamps and ownership. It replaces the contents of the local release archive, checksum and manifest and removes the previous signature. Build in a disposable checkout. Signing requires a separately protected release key.

### Release audit

The [0.7.1 audit](https://github.com/Golps/StarnestHub/blob/0.7.2/README.md#release-audit) used disposable Debian ARM64 virtual machines and synthetic devices. It covered setup isolation, owner access, bridge recovery, encrypted vault restart and camera transport. Selected codec checks ran under ARMv7 and amd64 emulation. That audit predates this portal. Physical hardware, real Google consent, Apple Home pairing and motion recordings require separate field verification.

## License and artwork

Starnest is an independent interoperability project. Its code and interface symbols use the [MIT License](LICENSE). Google retains rights to its product photos. [Third-party notices](THIRD_PARTY_NOTICES.md) cover the independent components and their licenses.
