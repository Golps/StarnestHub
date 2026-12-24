# Installation and operation

## Before installing

This walkthrough uses a new Raspberry Pi, a setup computer with a terminal, and an iPhone or iPad for Apple Home. You need internet access, a supported Nest device already working in Google Home, and the personal Google account that manages that home. Connect all three local devices to the same home LAN. Use an Apple Home owner account or a resident account with permission to add accessories. Existing Starnest owners should follow [Update a hub](#update-a-hub).

[Install on the Pi](#install-the-current-bundle) · [Trust the portal and enroll a passkey](#first-connection) · [Connect Google](#connect-google-device-access) · [Pair in Apple Home](#pair-and-select-devices)

1. **Image a spare card.** In Raspberry Pi Imager, select your Pi model, **Raspberry Pi OS Lite (64-bit)** for a Zero 2 W or newer 64-bit board, or **Lite (32-bit)** for an ARMv7 Pi 2. Check the [hardware table](../README.md#hardware-and-operating-system) for other models, including the unsupported original Pi Zero. Choose the spare card as the destination. Writing the OS erases it.
2. **Customize the OS before writing.** Set a recognizable hostname such as `nestpi`, choose a username and authentication method, and enable SSH. If using Wi-Fi, enter your home network details and country. Ethernet users can plug the Pi directly into the router. Let Imager finish verification, eject the card, insert it into the unpowered Pi and power it on. [Raspberry Pi Imager and headless setup](https://www.raspberrypi.com/documentation/computers/getting-started.html)
3. **Find the Pi.** In your router’s connected-device list, look for the hostname you chose. Note its LAN IPv4 address and reserve it in DHCP so the portal keeps the same address. Keep the setup computer on that LAN for both SSH and the first browser sign-in.

For an Orange Pi, choose a Debian-based image built for that specific board. For a 64-bit Intel or AMD machine, install Debian or Ubuntu Server. Once Linux is running with systemd, Python 3, and SSH, the remaining installation steps are the same. [Orange Pi Zero images](https://armbian.com/boards/orangepizero)

## Install the current bundle

On your setup computer, open a terminal and replace `YOUR_USER` with the username from Imager and `PI_IPV4` with the Pi’s address from your router. Run `ssh -4 YOUR_USER@PI_IPV4`. Confirm that the host key belongs to the new Pi. From the Pi’s own keyboard you can check an ED25519 fingerprint with `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`.

**Run this command in the Pi’s home directory.**

```sh
curl -fsSLo pi https://raw.githubusercontent.com/Golps/StarnestHub/main/install && sh pi
```

The installer includes the public verification key and installs [Starnest 1.0.0](https://github.com/Golps/StarnestHub/releases/tag/1.0.0).

Installation requires internet access, Python 3, curl, OpenSSL 3 and sudo privileges on the Pi. The command downloads the launcher over HTTPS and runs it after the download succeeds. The launcher fetches an immutable revision of the Python installer and checks its SHA-256 before it can request sudo. The installer verifies the pinned bundle digest and the Ed25519 signature before extraction. To resume an interrupted installation, run `sh pi` again from the same directory. You can also [inspect the installer](../scripts/install.py) or [verify the release with an independently trusted key](../README.md#download-and-verify).

Over direct IPv4 SSH, the installer uses the setup computer’s address for first enrollment. From a keyboard attached to the Pi it asks for the IPv4 address of the computer that will open the portal. Find that address in the computer’s network settings or the router’s device list. If you’ll open the browser on the Pi itself, enter the Pi’s LAN IPv4 address.

Expect a sudo prompt if required, a verified-bundle message, then the portal address and certificate fingerprint. Keep that terminal output visible and continue to [First connection](#first-connection). The first install can take several minutes. If a step fails, resolve the reported error and rerun the same command from the same setup computer. Existing Homebridge or Starnest systems use the [update guide](#update-a-hub).

### Manual installation

For manual setup, first [download and verify](../README.md#download-and-verify) the release on your setup computer. Keep the verified archive, checksum and trusted public key in the same folder. Expand the steps below to transfer and install them yourself.

<details>
<summary>Transfer the verified archive and run each installer</summary>

**On the setup computer**, open a terminal in the folder where the release passed verification. These commands use a macOS or Linux shell. Replace `YOUR_USER` with the username you chose in Imager and `PI_IPV4` with the Pi address from your router. Keep this terminal open so you can reuse `$PI` later.

```sh
PI='YOUR_USER@PI_IPV4'
ssh -4 "$PI" 'install -d -m 700 "$HOME/starnest-install"' &&
scp starnest.tar.gz starnest.sha256 trusted-release-signing.pub "${PI}:starnest-install/" &&
ssh -4 "$PI"
```

On the first SSH connection, check the fingerprint on the prompt. With a keyboard and display attached to the Pi, you can compare it with the matching key shown by `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` for an ED25519 prompt. If SSH refuses the connection, check the router entry, SSH setting and username before continuing. Once logged in, the prompt shows the Pi’s hostname.

**In the Pi’s SSH shell**, run the following block. It stops on the first failure. `SSH_CONNECTION` supplies the setup computer’s address from this direct IPv4 session. This is the computer allowed to enroll the first owner. Use its browser for the next step.

```sh
(
  set -eu
  cd "$HOME/starnest-install"
  sha256sum -c starnest.sha256
  ADMIN_IP=${SSH_CONNECTION%% *}
  python3 -c 'import ipaddress,sys; ip=ipaddress.IPv4Address(sys.argv[1]); sys.exit(ip.is_loopback or ip.is_unspecified)' "$ADMIN_IP" ||
    { echo 'Reconnect directly from the setup computer using IPv4 SSH.' >&2; exit 1; }
  printf 'Setup computer: %s\n' "$ADMIN_IP"
  sudo install -d -m 0755 /opt/starnest /etc/starnest
  sudo install -m 0644 trusted-release-signing.pub /etc/starnest/release-signing.pub
  sudo tar -xzf starnest.tar.gz -C /opt/starnest
  python3 /opt/starnest/scripts/check-platform.py
  sudo bash /opt/starnest/scripts/install-runtime.sh
  sudo bash /opt/starnest/scripts/install-portal.sh "$ADMIN_IP"
  sudo bash /opt/starnest/scripts/install-video-security.sh
  for unit in homebridge starnest-portal avahi-daemon; do
    printf '%s: ' "$unit"
    systemctl is-active "$unit"
  done
)
```

Expect `starnest.tar.gz: OK`, a compatible platform result, and `active` for each of the three services. If a command fails, resolve that error before proceeding. A new Google Device Access installation needs only these three installers. Continue to [First connection](#first-connection).

The runtime script installs Homebridge from its official signed Debian repository, checks the bundled Node.js major version, installs the pinned Google Nest SDM, Nest Accfactory and FFmpeg packages, verifies required codecs, and applies the reviewed camera-control policy. On a fresh Homebridge installation, Starnest isolates the upstream setup service from the LAN until the portal installer saves its loopback binding. Run all three installation steps before opening the portal.

Starnest verifies the upstream SDM and FFmpeg npm tarballs against pinned SHA-512 digests, then prepares local packages with the reviewed dependencies. The package sources stay in `/var/lib/homebridge/.starnest-packages` so future npm operations can resolve them. Keep that directory when backing up Homebridge. Use the Starnest installer for updates to these plugins. Installing the stock SDM package directly restores its upstream dependency choices.

The portal installer creates a limited service account, local TLS certificate, allowed-host configuration, and hardened systemd service. It preserves existing Homebridge pairing identities and application state. The installer will restart Homebridge.

</details>

## First connection

**After the one-command install**, open **https://starnest.local** in the setup computer’s browser. At the initial certificate warning, open the certificate details for **Starnest local portal**. Compare the SHA-256 fingerprint with the one printed by the installer. If they match, export the public certificate from the viewer as `starnest-local.crt` and trust it for HTTPS as described below. If the browser offers a trust setting directly, you can use it after comparing the fingerprint.

If the browser cannot export the certificate, copy it over SSH instead. Open another terminal **on the setup computer**, substitute the same username and Pi address, and check the downloaded certificate’s fingerprint.

```sh
scp YOUR_USER@PI_IPV4:/usr/local/share/starnest/portal.crt starnest-local.crt
openssl x509 -in starnest-local.crt -noout -fingerprint -sha256
```

<details>
<summary>Certificate transfer after a manual installation</summary>

In the Pi’s SSH shell, export the public certificate and check its fingerprint.

```sh
sudo cat /etc/starnest/tls/cert.pem > "$HOME/starnest-install/starnest-local.crt" &&
openssl x509 -in "$HOME/starnest-install/starnest-local.crt" -noout -fingerprint -sha256
```

On the setup computer, copy `starnest-install/starnest-local.crt` from the Pi with SCP and compare its SHA-256 fingerprint with the value printed over SSH.

</details>

Trust the matching certificate for HTTPS in the browser you will use. On macOS with Safari, open **Keychain Access**, select the **login** keychain, import `starnest-local.crt`, double-click **Starnest local portal**, expand **Trust**, and set **Secure Sockets Layer (SSL)** to **Always Trust**. Close the certificate window and confirm the change. On Linux, use your browser’s certificate manager or distribution trust store for the verified certificate. [Apple’s certificate trust instructions](https://support.apple.com/guide/keychain-access/kyca11871/mac)

1. Open **https://starnest.local** on that computer. Proceed when the browser accepts the certificate. Passkey enrollment requires this exact hostname. If the page cannot be found, check `avahi-daemon` on the Pi and confirm the computer is on the same LAN with multicast enabled. A certificate mismatch means you should recheck the Pi’s identity before trusting anything.
2. Select **Set up with a passkey**. Choose **iCloud Keychain**, **Google Password Manager** or **Hardware security key**. Select **Create passkey** and complete the browser prompt. Finish setup within five minutes. Your browser or device decides where the credential is stored.
3. Confirm your credential appears, then choose **Continue**. Test **Sign in with passkey** in another browser session before closing the setup session. Keep your Pi’s SSH login available for [owner recovery](security.md#sessions-and-fallback).

### Use the portal on an iPhone or iPad

From Starnest 1.1.0, the sign-in page and **Settings → Trust on your devices** have these steps and the certificate. A hub that started on 1.0.0 needs a [renewed certificate](#renew-the-portal-certificate) first.

1. Open **https://starnest.local** in Safari on the phone and download the certificate from the sign-in page.
2. Open **Settings → Profile Downloaded → More Details** and compare the SHA-256 fingerprint with the one in the portal’s Settings on your setup computer. If it matches, tap **Install**.
3. Open **Settings → General → About → Certificate Trust Settings** and turn on **Starnest local portal**. [Apple’s instructions](https://support.apple.com/102390)

The certificate can vouch only for this hub’s name and address. It can’t be used to impersonate other sites.

## Connect Google Device Access

If the Google guide isn’t open, select **Connect account** on the overview. Use one personal Google account throughout and leave the portal open. The guide remembers the step in this tab. If you reload, enter your project details again when prompted. Google Cloud handles sign-in and events. A separate Device Access project ties those credentials to the Nest devices you choose.

If you already have both projects and a subscription, choose **I have my project details** and [enter the four values](#enter-your-project-details). Existing Accfactory hubs keep their current Nest connection and skip this guide.

### Register for Device Access

Confirm that Google [supports your device](https://developers.google.com/nest/device-access/supported-devices). In the [Device Access Console](https://console.nest.google.com/device-access), register the personal account that manages your home. Google requires a one-time, non-refundable **$5** registration fee per account before it allows project creation. The registration stays with that account. Workspace accounts are ineligible. [Google’s registration guide](https://developers.google.com/nest/device-access/get-started)

### Create a Cloud project

1. In the [Google Cloud Console](https://console.cloud.google.com/), create a dedicated project and keep it selected. Enable **Smart Device Management API** and **Cloud Pub/Sub API**.
2. In Google Auth Platform, provide the app name and contact email and choose **External** for the audience. If asked for scopes, add `https://www.googleapis.com/auth/sdm.service` and `https://www.googleapis.com/auth/pubsub`.
3. In **Testing**, add your account as a test user. Test grants for these scopes normally expire after seven days. For ongoing access, switch to **In production** and authorize again. Follow Google’s prompts for your personal-use project.

### Create an OAuth client

Open **Clients** and create a **Web application** client. Use **Copy** on the hub to enter exactly `https://www.google.com` under **Authorized redirect URIs**. Keep the client ID and secret secure. If you download the JSON file now, you can import the two values later. The hub needs no public internet address or inbound port.

### Link your Nest project

In the Device Access Console, create a project using that OAuth client ID. Select **Enable events**, then **Create Project**. Save the project UUID, the long ID with four hyphens. You’ll use the Google Cloud project ID separately for Pub/Sub.

### Set up events

Events carry notifications such as doorbell rings. [Google’s event setup guide](https://developers.google.com/nest/device-access/subscribe-to-events) explains topic ownership and billing. Google Cloud usage charges may apply.

1. In your Cloud project, open **Pub/Sub → Topics → Create topic**. Choose an ID such as `nest-events`.
2. Grant the group `sdm-publisher@googlegroups.com` the **Pub/Sub Publisher** role on that topic.
3. In Device Access, edit the project’s Pub/Sub topic. Enter its full name, `projects/YOUR_CLOUD_PROJECT/topics/YOUR_TOPIC`. If you see a retired `projects/sdm-prod/topics/enterprise-…` topic, disable it and enable events using the topic in your own Cloud project.
4. In Cloud Pub/Sub, choose **Subscriptions → Create subscription**, select that topic and choose **Pull** delivery. Give it an ID such as `starnest-events`. You can reuse an existing pull subscription for this topic. Copy its full name. The authorizing account needs permission to read and consume the subscription.

### Enter your project details

In Starnest, fill in these four values. **Import OAuth JSON** reads the web client file in your browser and fills in the client ID and secret. Keep the file private.

| Starnest field | Where to copy the value |
|---|---|
| Device Access project ID | Device Access Console → your project → Project ID (the UUID) |
| OAuth client ID | Google Cloud → Google Auth Platform → Clients → your web client |
| OAuth client secret | The secret saved when creating that same web client |
| Pull subscription name | Google Cloud → Pub/Sub → Subscriptions → your pull subscription. Copy the full `projects/…/subscriptions/…` name. |

### Authorize your home

1. Select **Continue to authorization**, then **Open Google authorization**. In the new tab, choose the correct Google account, home and supported devices. Approve device and Pub/Sub access.
2. Google redirects to its homepage. Copy the **entire address** from that tab, including the one-time code. Paste it only into **Google return address** on your hub within 15 minutes. Keep it out of chat, screenshots and support requests.
3. Choose **Verify and save connection**. Starnest checks device discovery and the pull subscription before saving. Check the device count, then [load accessories and pair](#pair-and-select-devices). Event delivery still depends on the topic and publisher grant.

| If you see this | Check this first |
|---|---|
| Redirect URI mismatch | Compare the exact URI on the web application OAuth client with the one in the guide. |
| Google rejects the test user | Check the Cloud project’s audience and the email of the current account. |
| Authorization expired or the code was already used | Select **Start authorization again**. Use the newest Google tab and copy its complete return address. |
| Google returned no devices | Choose the home that contains your supported devices and authorize them. |
| The subscription cannot be read | Use the full pull subscription name and check the granting account’s Pub/Sub permissions. |
| Live video works but rings or motion are missing | Check that the topic in Device Access matches the subscription’s topic and that Google has the publisher grant. |

When Google ends the hub’s access, the overview shows **Google sign-in needed**. Select **Reconnect Google** there or in **Settings → Nest connection**. Your project details stay saved, so you only approve access again and paste the new return address. If this happens every seven days, your Cloud project is still in Testing. Change sharing or revoke access in [Google Partner Connections](https://nestservices.google.com/partnerconnections). After changing device selection, use **Settings → Restart bridge**.

Device Access uses its own Homebridge platform. The local recorder, RTSP feeds and per-accessory switches are available only for existing Accfactory connections. HomeKit Secure Video depends on the camera, event delivery, Apple Home settings and hub capacity.

## Pair and select devices

1. After **Verify and save connection**, check the authorized-device count. Choose **Restart bridge**, confirm, allow about a minute, then refresh. Wait for the overview to show **Bridge running**. If setup reports that Google returned no devices, review the selected Google home, device permissions and [supported models](https://developers.google.com/nest/device-access/supported-devices).
2. On the setup computer, open **Apple Home** in the connection row to reveal the pairing details. Leave the QR code and eight-digit HomeKit setup code visible. Keep the code private.
3. On an iPhone or iPad connected to the same LAN, open **Home** and select the intended home. Tap **+ → Add Accessory** and scan the QR code on the computer. For manual entry, choose **More options**, select **Starnest**, and enter the eight-digit code. If Home displays an uncertified-accessory notice, confirm it is the bridge you just set up before continuing. Follow the prompts to select a room and name the accessories. [Apple’s pairing instructions](https://support.apple.com/guide/iphone/iph125110541/ios)
4. With the bundled Google Device Access integration, the camera, doorbell and thermostat accessories are registered on the bridge. Pair the bridge once. In Home, open a camera for live view or open a thermostat and check its current temperature. To test recording with a compatible Apple home hub and iCloud+ plan, enable **Stream & Allow Recording** in the camera’s settings, trigger motion and look for a new event on its timeline.

If Starnest is missing from **More options**, check that the phone and Pi share a LAN that permits multicast, and that both Homebridge and Avahi are active. If the portal says the bridge is already paired, check **Home Settings → Home Hubs & Bridges** in the selected home, then look in its rooms for the accessories. [Apple’s pairing troubleshooting](https://support.apple.com/en-us/126198)

The earlier [0.7.1 audit](https://github.com/Golps/StarnestHub/blob/0.7.2/README.md#release-audit) used Debian ARM64 virtual machines and synthetic devices. Check real Google consent, Apple Home pairing and live camera behavior on your installation.

On an existing Accfactory connection, use the switch beside a device to include it. Open **HomeKit options** for supported extra controls, which default off. Changes save automatically and restart the bridge. Excluded devices remain in the dashboard inventory so they can be enabled again.

A hidden camera motion control does not disable its internal HKSV motion events. After pairing, verify a real motion-triggered recording in Apple Home.

## Owner sign-in

Sign in once as the local owner to manage the hub and access recordings. Enroll and test a second passkey or hardware key at the trusted HTTPS hostname under **Settings → Sign-in &amp; recovery**. The installer adds a protected short-lived local bridge authorization timer and keeps Homebridge login enabled. Existing accounts, recordings, and pairing identities are preserved. See [security](security.md) before disabling administrator-password fallback. No passkey is enrolled by the installer.

## Recording and RTSP

Existing Accfactory installations that need this feature can run `sudo bash /opt/starnest/scripts/install-media.sh` after completing portal installation. The optional media installer selects the official MediaMTX archive for the installed userspace and verifies its pinned SHA-256 digest, installs a separate unprivileged recorder service, and adds the reviewed shared-output camera hook. It restarts Homebridge and the portal once. Both recording and RTSP remain off until enabled in settings. See [recording operation](recording.md) for storage, category, and performance limits.

## Encrypted recording storage

Local recording requires an encrypted recording volume. RTSP can operate independently. Install the optional storage tools with `sudo apt-get install cryptsetup e2fsprogs`. Provisioning requires a dedicated, independently saved 32-byte recovery key, `cryptsetup`, and free space for the chosen vault plus a 10 GB reserve on its backing filesystem. Provisioning requires an **empty** recording library and stops if it detects existing recordings. It preallocates the chosen size (10–220 GB, default 220 GB), verifies the recovery key, and installs fail-closed startup. Do not run it until a separate secure copy of the recovery key is available and the volume capacity is suitable for your drive. The automatic key stays on the system drive. Someone who takes both the key and the recording storage can recover the clips.

A trusted administrator can stage the independently saved key in a root-only temporary file on the hub and run `sudo bash /opt/starnest/scripts/provision-recordings-vault.sh /path/to/staged-recovery-key`. For a smaller vault, add the size in GB as a second argument, for example `sudo bash /opt/starnest/scripts/provision-recordings-vault.sh /path/to/staged-recovery-key 20`. This example needs 30 GB free at provisioning. Set the portal clip budget below the vault size to allow for the 5 GB recording reserve and filesystem overhead. After successful setup, securely transfer the LUKS header backup from `/var/lib/starnest-vault/header-backup.bin` to a separate protected location, verify it, and remove the temporary staged key. Never commit or share the key. Keep the recovery key and header backup separately from the hub. See [security and encryption boundaries](security.md).

## Runtime paths

| Path | Purpose |
|---|---|
| `/opt/starnest` | Reviewed application, installers, service source, and documentation |
| `/etc/starnest` | Host restrictions and TLS material |
| `/var/lib/starnest-portal` | Protected sessions and known-device inventory |
| `/var/lib/homebridge` | Homebridge account configuration, device state, and pairing data |
| `/var/lib/starnest-media` | Protected recorder settings, camera catalog, and RTSP credentials |
| `/var/lib/starnest-recordings` | Private MP4 recordings, thumbnails, previews, and metadata |
| `/var/lib/starnest-media-buffer` | Service-private 48 MiB memory mount, excluded from source and releases |
| `/var/lib/starnest-maintenance` | Maintenance backups from older installations |
| `/var/lib/homebridge/.starnest-plugin-originals` | Hash-checked plugin originals used for patching and rollback |

These state directories are not source or release inputs. Preserve them across application updates. Never upload their contents to GitHub.

## Inspect service health

```sh
systemctl status starnest-portal homebridge
```

Keep logs local because they can contain account and device details. The portal reports live bridge status and known accessories, but does not guarantee that every camera can stream concurrently on the target hardware.

## Rebuild

Run these checks in a disposable checkout from the repository root.

```sh
npm test
npm run test:policy
npm run build
```

The build writes one current bundle, SHA-256 checksum, and manifest under `release/`. Rebuilding identical inputs produces identical archive bytes. The source-hash-checked camera policy must be reviewed before upgrading its pinned plugin version.

<a id="verify-updates"></a>

## Update a hub

From Starnest 1.1.0, open **Settings → Updates & backup → Check for updates**, then **Install update**. Apple Home and the portal are unavailable for a few minutes. Sign in again when the portal returns. The hub asks GitHub for the latest release only when you select the button.

The portal can’t install anything itself. It leaves a request, and a system service downloads the latest release, checks its signature against the key already on the hub, refuses anything that isn’t newer, and then installs it. If a step fails or the hub loses power, the previous version comes back with its plugins and settings. Homebridge itself comes from its own package repository and stays at the version that was installed.

You can do the same over SSH.

```sh
sudo python3 -I /opt/starnest/scripts/update.py --check
sudo python3 -I /opt/starnest/scripts/update.py
```

The version you replaced stays in `/var/lib/starnest-maintenance/before-update-…` until the next update.

### Update from 1.0.0

Starnest 1.0.0 has no updater. Run this on the hub once a newer release is published. It checks the release with the verifier and key the hub already has, takes the updater from that verified release, and runs it.

```sh
(
  set -eu
  cd "$(mktemp -d)"
  for name in starnest.tar.gz starnest.sha256 starnest.sig; do
    curl -fsSLO "https://github.com/Golps/StarnestHub/releases/latest/download/$name"
  done
  /opt/homebridge/bin/node /opt/starnest/scripts/verify-release.mjs starnest.tar.gz starnest.sig
  tar -xzf starnest.tar.gz scripts/update.py
  sudo python3 -I scripts/update.py --from .
)
```

If your hub still trusts the 0.7.1 or earlier key, follow the [one-time verification steps](#signing-key-transition-for-072) first. Keep the trusted public key at `/etc/starnest/release-signing.pub`, owned by root with mode 0644. Never replace it from a downloaded bundle.

For local builds, `npm run build` produces an unsigned archive. Signing requires a separately protected Ed25519 private key via `STARNEST_RELEASE_SIGNING_KEY` and `npm run sign`.

Media installations moving from a release before 0.5.6 must run `bash /opt/starnest/scripts/install-streaming-tls.sh` as root and restart `starnest-media`. The script creates a separate streaming certificate without changing portal trust. External recorders must use the RTSPS address and trust that certificate. It is valid for ten years. Plan ahead to update recorder trust when renewing it. Your camera selections, recording settings and HomeKit pairing can stay in place.

## Back up and move to a new hub

From Starnest 1.1.0, open **Settings → Updates & backup**, enter a passphrase of at least 12 characters, and select **Download backup**. The encrypted file holds your Google connection, Apple Home pairing, passkeys, device choices and the portal certificate. Store the passphrase somewhere safe. Without it, nobody can open the file. Recordings, recorder settings, the recordings vault and signed-in browsers are not included.

To replace a failed card or move to other hardware:

1. **Turn off the old hub.** Two hubs with the same Apple Home identity interfere with each other.
2. [Install Starnest](#install-the-current-bundle) on the new hub. You can skip the portal setup. The restore command needs Starnest 1.1.0 or later.
3. Copy the backup to the hub and run the restore command there.

```sh
scp starnest-YYYY-MM-DD.backup YOUR_USER@PI_IPV4:
ssh -4 YOUR_USER@PI_IPV4
sudo /opt/homebridge/bin/node /opt/starnest/scripts/restore-backup.mjs starnest-YYYY-MM-DD.backup
```

The new hub takes over the old one’s name, certificate and pairing, so your passkeys, trusted devices, rooms and automations keep working. The files it replaced stay in `/var/lib/starnest-maintenance/before-restore-…`.

## Renew the portal certificate

New hubs create a certificate that is valid for 820 days. Hubs installed with 1.0.0 have one for 365 days that iPhone and iPad don’t accept. The overview warns you a month before it expires. Renewing means trusting the new certificate on every device again, so Starnest never does it by itself.

```sh
sudo bash /opt/starnest/scripts/portal-certificate.sh --renew
```

The command prints the new fingerprint. If the hub’s address changed, it also adds the current one. Passkeys keep working after you trust the new certificate.

### Signing key transition for 0.7.2

<details>
<summary>Expand if your hub still trusts the 0.7.1 or earlier release key</summary>

The release signing identity changed for 0.7.2. The earlier private signing key was unavailable, so the old identity cannot certify the replacement. There is no automatic trust transfer. This change has no effect on a running hub. Your owner passkeys, Google authorization, Apple Home pairing, portal certificate and recording keys are separate.

**If you already have a working hub**, keep it running until you have a backup and can verify the replacement fingerprint through an independent trusted channel. Do not run the fresh installer on it. Keep a copy of the old trusted public key and the matching signed release for rollback. A signature error against the old key is expected. Do not bypass the verifier.

The SHA-256 fingerprints below cover the exact public PEM file bytes. For reference, the 0.7.1 key is `e31f8c4a38a03e4d2f851f375511c04382905aa58361046a433bd4185597a4d4` and the 0.7.2 key is `fb1dc220d2063628d0cc1f8d4cc2edd25baf91ab2c4cf02463b5b63479298fee`. A fingerprint read only from the same location as the download cannot establish independent trust.

1. Obtain the replacement [0.7.2 public key](https://github.com/Golps/StarnestHub/blob/0.7.2/security/release-signing.pub) separately and save it as `starnest-0.7.2.pub`. Put it in a private staging folder on the hub with the three release files.
2. On the hub run `sha256sum starnest-0.7.2.pub`. Compare the entire digest to the independently confirmed fingerprint. Stop on any mismatch.
3. Run `sha256sum -c starnest.sha256`, then use your existing verifier with the explicit, verified key as shown below. Stop on any error.

```sh
/opt/homebridge/bin/node /opt/starnest/scripts/verify-release.mjs starnest.tar.gz starnest.sig starnest-0.7.2.pub
```

4. Extract `scripts/update.py` from the bundle you just verified. Replace `/etc/starnest/release-signing.pub` with the verified public key after keeping a copy of the old one, then run the updater with `--from` as shown [above](#update-from-100). The command to install the key is `sudo install -o root -g root -m 0644 starnest-0.7.2.pub /etc/starnest/release-signing.pub`. If rolling back, restore the old key with the old application and state. Never install a key from inside an unverified archive.

</details>
