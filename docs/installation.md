# Installation and operation

## Before you start

You need:

- A [supported Raspberry Pi](../README.md#hardware-and-operating-system) with its power supply and a spare microSD card of 8 GB or more. Writing the card erases it.
- A Mac, Windows or Linux computer that can write the card.
- A supported Nest device that already works in Google Home, and the personal Google account that manages that home.
- An iPhone or iPad with an Apple Home that you own, or where you may add accessories.

Everything has to be on the same home network, without guest Wi-Fi in between. If you already have a Starnest hub, [update it](#update-a-hub) instead.

[Write the card](#write-the-card) · [First setup](#first-setup) · [Connect Google](#connect-google-device-access) · [Pair in Apple Home](#pair-and-select-devices)

## Write the card

1. Install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) 2 or newer.
2. Download the [Starnest card file](https://github.com/Golps/StarnestHub/releases/latest/download/starnest.rpi-imager-manifest) and open it. If your computer doesn’t know the file, open Imager, go to **App Options → Content Repository → Edit → Use custom file** and select it.
3. Choose your Raspberry Pi, then **Starnest**, then your card.
4. If Imager offers customization:
   - **Wi-Fi:** enter your home network and country. With a network cable, skip this. A cable is more reliable for cameras.
   - **User and SSH:** recommended. You need them only if you ever [recover access](#recover-access) or restore a backup.
   - **Hostname:** leave it as it is. The hub is always at **starnest.local**.
5. Write the card, put it in the Pi and connect the power.

The card holds the current Raspberry Pi OS Lite and a small service that installs the latest Starnest when the Pi first starts. It contains no accounts, passwords or keys, and an older card still installs the newest release.

Open **http://starnest.local** on a phone or computer at home. It can take two minutes to appear. The hub then shows its progress. Setting itself up can take up to 20 minutes. It needs internet access. If the power goes out or a download fails, it continues by itself.

### If starnest.local doesn’t open

- Wait two minutes after connecting the power, and check that the address starts with **http://**.
- Check that your phone is on your home Wi-Fi, not on mobile data, guest Wi-Fi or a VPN.
- Look for **starnest** in your router’s device list and open its address, for example `http://192.168.1.20`. If this works, your network blocks local names. Look for a multicast or mDNS setting in your router.
- If the hub isn’t in that list, check the cable. For Wi-Fi, write the card again and check the network name, password and country.

## Install on another computer

For an existing Raspberry Pi OS Lite system, a 32-bit Pi 2, an Orange Pi or a 64-bit Intel or AMD computer, install Starnest with one command. The system needs to be a fresh Debian, Ubuntu Server, Armbian or Raspberry Pi OS with systemd, internet access and sudo, without Homebridge. For an Orange Pi, use an image built for that board. [Orange Pi Zero images](https://armbian.com/boards/orangepizero)

Run this in the hub’s terminal:

```sh
curl -fsSLo pi https://raw.githubusercontent.com/Golps/StarnestHub/main/install && sh pi
```

This always installs the [latest release](https://github.com/Golps/StarnestHub/releases/latest). It downloads the release from GitHub over HTTPS and checks that it arrived intact before asking for sudo. The installation takes several minutes. If it stops, solve the reported problem and run the command again to continue. When it’s done, go to [First setup](#first-setup). You can [read the installer](../scripts/install.py) first.

### Manual installation

You can also transfer the release yourself. First [download and check it](../README.md#download-and-verify) on your computer.

<details>
<summary>Transfer the verified archive and run each installer</summary>

**On your computer**, open a terminal in the folder where the release passed verification. These commands use a macOS or Linux shell. Replace `YOUR_USER` with the username you chose in Imager and `PI_IPV4` with the Pi address from your router. Keep this terminal open so you can reuse `$PI` later.

```sh
PI='YOUR_USER@PI_IPV4'
ssh -4 "$PI" 'install -d -m 700 "$HOME/starnest-install"' &&
scp starnest.tar.gz starnest.sha256 "${PI}:starnest-install/" &&
ssh -4 "$PI"
```

On the first SSH connection, check the fingerprint on the prompt. With a keyboard and display attached to the Pi, you can compare it with the matching key shown by `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` for an ED25519 prompt. If SSH refuses the connection, check the router entry, SSH setting and username before continuing. Once logged in, the prompt shows the Pi’s hostname.

**In the Pi’s SSH shell**, run the following block. It stops on the first failure.

```sh
(
  set -eu
  cd "$HOME/starnest-install"
  sha256sum -c starnest.sha256
  sudo install -d -m 0755 /opt/starnest /etc/starnest
  sudo tar -xzf starnest.tar.gz -C /opt/starnest
  python3 /opt/starnest/scripts/check-platform.py
  sudo bash /opt/starnest/scripts/install-runtime.sh
  sudo bash /opt/starnest/scripts/install-portal.sh
  sudo bash /opt/starnest/scripts/install-video-security.sh
  for unit in homebridge starnest-portal avahi-daemon; do
    printf '%s: ' "$unit"
    systemctl is-active "$unit"
  done
)
```

Expect `starnest.tar.gz: OK`, a compatible platform result, and `active` for each of the three services. If a command fails, resolve that error before proceeding. A new Google Device Access installation needs only these three installers. Continue to [First setup](#first-setup).

The runtime script installs Homebridge from its official signed Debian repository, checks the Homebridge and Node.js versions, installs the pinned Google Nest SDM, Nest Accfactory and FFmpeg packages, verifies required codecs, and applies the reviewed camera-control policy. On a fresh Homebridge installation, Starnest isolates the upstream setup service from the LAN until the portal installer saves its loopback binding. Run all three installation steps before opening the portal.

Starnest verifies the upstream SDM and FFmpeg npm tarballs against pinned SHA-512 digests, then prepares local packages with the reviewed dependencies. The package sources stay in `/var/lib/homebridge/.starnest-packages` so future npm operations can resolve them. Keep that directory when backing up Homebridge. Use the Starnest installer for updates to these plugins. Installing the stock SDM package directly restores its upstream dependency choices.

The portal installer creates a limited service account, local TLS certificate, allowed-host configuration, and hardened systemd service. It preserves existing Homebridge pairing identities and application state. The installer will restart Homebridge.

</details>

## First setup

1. Open **http://starnest.local** and select **Open Starnest**. Your browser warns that the connection isn’t private, because your hub made its own certificate. The page shows how to continue in each browser. To confirm that you’re connected to your own hub, compare the certificate’s SHA-256 fingerprint with the one the installer printed. A ready-made card shows it on a screen connected to the Pi.
2. Choose a username and a password of at least 8 characters. The first person who opens a new hub becomes its owner, so do this as soon as it’s ready.
3. Select **Connect account** and continue with [Google](#connect-google-device-access).

If the page asks you to sign in and you never chose a password, someone else on your network set up the hub first. Write the card again.

### Stop the browser warning

This is optional for passwords and required for passkeys. Do it once on each device. The hub renews its own certificate from then on, and your devices accept the new one by themselves. The certificate can vouch only for this hub’s name and address, never for other sites.

To make sure the file came from your hub, you can compare its SHA-256 fingerprint with the one under **Settings → Stop the browser warning → Check the certificate** on a device where you’re already signed in.

**iPhone or iPad**

1. Open **https://starnest.local** in Safari and download the certificate from the sign-in page.
2. Open **Settings → Profile Downloaded** and tap **Install**.
3. Open **Settings → General → About → Certificate Trust Settings** and turn on **Starnest local portal**. [Apple’s instructions](https://support.apple.com/102390)

**Mac**

Download `https://starnest.local/starnest-local.crt` and open it in **Keychain Access**. Double-click **Starnest local portal**, expand **Trust** and set **Secure Sockets Layer (SSL)** to **Always Trust**. [Apple’s instructions](https://support.apple.com/guide/keychain-access/kyca11871/mac)

**Windows, Linux and Firefox**

Download the same file and import it as a trusted authority in your system’s or browser’s certificate settings.

### Add a passkey

Once a device trusts the certificate, open **https://starnest.local** there, sign in and go to **Settings → Sign-in &amp; recovery**. Choose **iCloud Keychain**, **Google Password Manager** or **Hardware security key**, then **Create passkey**. Test it in another browser session: on the sign-in page, **Sign in with passkey** opens your device’s prompt straight away. Enabling a passkey requires sign-in for the whole portal.

### Recover access

If you forget your password or lose your passkeys, create a one-time code in the hub’s terminal:

```sh
sudo python3 /opt/starnest/scripts/create-recovery-code.py
```

On the sign-in page, open **Recover access** and enter the code within 10 minutes. You then choose a new password, or a new passkey if your hub doesn’t use a password. Nothing else on the hub changes.

This needs the user account that you can add in Raspberry Pi Imager. Without one, [write a new card](#write-the-card) with a user and SSH, then [restore your backup](#back-up-and-move-to-a-new-hub).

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

### Reconnect an existing Accfactory hub

These hubs sign in through home.nest.com, which Google retires with the Nest app on January 25, 2027. Google hasn’t said whether the sign-in behind it stops too. Google Home sign-in doesn’t use that site. It is new and marked experimental by the plugin’s developer. You need a Mac with macOS 14 or later once; the hub itself doesn’t change. If the hub still uses a legacy Nest account, move it to a Google account first.

1. Open **Settings → Nest connection → Reconnect your Google account**.
2. Download the [Nest Accfactory sign-in tool](https://github.com/n0rt0nthec4t/homebridge-nest-accfactory/releases/tag/mac-sign-in-v0.1.1) from the plugin’s developer and open the disk image.
3. In Terminal, run `"/Volumes/Nest Accfactory Sign-in/nest-sign-in"` and sign in with the Google account that manages your Nest home.
4. Paste the **Refresh token** and **Device ID** into the hub and choose **Check and restart bridge**.

The hub first checks the sign-in with Google. If Google refuses it, your saved connection stays as it was. With a different Google account, your accessories stop responding until you reconnect with the right one. Your device choices and Apple Home pairing stay. Terminal keeps showing the token, so close its window afterwards. **Use the Nest website instead** keeps the earlier method while Google still offers it.

Device Access uses its own Homebridge platform. The local recorder, RTSP feeds and per-accessory switches are available only for existing Accfactory connections. HomeKit Secure Video depends on the camera, event delivery, Apple Home settings and hub capacity.

## Pair and select devices

1. After **Verify and save connection**, check the authorized-device count. Choose **Restart bridge**, confirm, allow about a minute, then refresh. Wait for the overview to show **Bridge running**. If setup reports that Google returned no devices, review the selected Google home, device permissions and [supported models](https://developers.google.com/nest/device-access/supported-devices).
2. On a computer, open **Apple Home** in the connection row to reveal the pairing details. Leave the QR code and eight-digit HomeKit setup code visible. Keep the code private.
3. On an iPhone or iPad connected to the same LAN, open **Home** and select the intended home. Tap **+ → Add Accessory** and scan the QR code on the computer. For manual entry, choose **More options**, select **Starnest**, and enter the eight-digit code. If Home displays an uncertified-accessory notice, confirm it is the bridge you just set up before continuing. Follow the prompts to select a room and name the accessories. [Apple’s pairing instructions](https://support.apple.com/guide/iphone/iph125110541/ios)
4. With the bundled Google Device Access integration, the camera, doorbell and thermostat accessories are registered on the bridge. Pair the bridge once. In Home, open a camera for live view or open a thermostat and check its current temperature. To test recording with a compatible Apple home hub and iCloud+ plan, enable **Stream & Allow Recording** in the camera’s settings, trigger motion and look for a new event on its timeline.

If Starnest is missing from **More options**, check that the phone and Pi share a LAN that permits multicast, and that both Homebridge and Avahi are active. If the portal says the bridge is already paired, check **Home Settings → Home Hubs & Bridges** in the selected home, then look in its rooms for the accessories. [Apple’s pairing troubleshooting](https://support.apple.com/en-us/126198)

The earlier [0.7.1 audit](https://github.com/Golps/StarnestHub/blob/0.7.2/README.md#release-audit) used Debian ARM64 virtual machines and synthetic devices. Check real Google consent, Apple Home pairing and live camera behavior on your installation.

On an existing Accfactory connection, use the switch beside a device to include it. Open **HomeKit options** for supported extra controls, which default off. Changes save automatically and restart the bridge. Excluded devices remain in the dashboard inventory so they can be enabled again.

A hidden camera motion control does not disable its internal HKSV motion events. After pairing, verify a real motion-triggered recording in Apple Home.

## Owner sign-in

Sign in once as the local owner to manage the hub and access recordings. The installer adds a protected short-lived local bridge authorization timer and keeps Homebridge login enabled. Existing accounts, recordings, and pairing identities are preserved. See [security](security.md) before disabling administrator-password fallback.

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

The build writes one current bundle, SHA-256 checksum, and manifest under `release/`. Rebuilding identical inputs produces identical archive bytes. GitHub Actions builds the published release from the same source. The source-hash-checked camera policy must be reviewed before upgrading its pinned plugin version.

<a id="verify-updates"></a>

## Update a hub

From Starnest 1.1.0, open **Settings → Updates & backup → Check for updates**, then **Install update**. The portal shows whether the hub is downloading, installing or restarting, on every device that opens it. Apple Home and the portal are unavailable for a few minutes of that. Select **Continue** when the update ends, and sign in again if asked. The hub asks GitHub for the latest release only when you select the button.

On hubs with local recording or RTSPS installed, the update also restarts the recorder and waits for its local status endpoint. Schedule the update for a quiet time. Live streams disconnect and a recording still in progress can be interrupted. Check playback and reconnect any external viewers after the update.

If the application, Homebridge plugins and maintenance backup are on separate filesystems, recovery needs enough free space on each destination to stage its previous files. If recovery reports insufficient space, keep the maintenance snapshot and recovery journal intact. Free space on the affected filesystem before retrying recovery.

The portal can’t install anything itself. It leaves a request, and a system service downloads the latest release, checks that it arrived intact, refuses anything that isn’t newer, and then installs it. If a step fails or the hub loses power, the previous version comes back with its plugins and settings. Homebridge itself comes from its own package repository and stays at the version that was installed.

You can do the same over SSH.

```sh
sudo python3 -I /opt/starnest/scripts/update.py --check
sudo python3 -I /opt/starnest/scripts/update.py
```

The version you replaced stays in `/var/lib/starnest-maintenance/before-update-…` until the next update.

<a id="update-from-100"></a>

### Update from 1.0.0 or earlier

These hubs have no updater yet, so the first update runs over SSH. Later updates work from Settings. Make a copy of the hub’s card, then run this on the hub:

```sh
(
  set -eu
  cd "$(mktemp -d)"
  for name in starnest.tar.gz starnest.sha256; do
    curl -fsSLO "https://github.com/Golps/StarnestHub/releases/latest/download/$name"
  done
  sha256sum -c starnest.sha256
  tar -xzf starnest.tar.gz scripts/update.py
  sudo python3 -I scripts/update.py --from .
)
```

Releases up to 1.0.0 were signed with a separate key. Starnest no longer uses one, so the `verify-release.mjs` steps in older guides don’t apply to 1.1.0 or later.

Media installations moving from a release before 0.5.6 must run `bash /opt/starnest/scripts/install-streaming-tls.sh` as root and restart `starnest-media`. The script creates a separate streaming certificate without changing portal trust. External recorders must use the RTSPS address and trust that certificate. It is valid for ten years. Plan ahead to update recorder trust when renewing it. Your camera selections, recording settings and HomeKit pairing can stay in place.

## Back up and move to a new hub

From Starnest 1.1.0, open **Settings → Updates & backup**, enter a passphrase of at least 12 characters, and select **Download backup**. The encrypted file holds your Google connection, Apple Home pairing, passkeys, device choices and the portal certificate. Store the passphrase somewhere safe. Without it, nobody can open the file. Recordings, recorder settings, the recordings vault and signed-in browsers are not included.

To replace a failed card or move to other hardware:

1. **Turn off the old hub.** Two hubs with the same Apple Home identity interfere with each other.
2. [Write a new card](#write-the-card) with a user and SSH enabled in Raspberry Pi Imager, or [install Starnest](#install-on-another-computer) on the new hub. Wait until the installation is done. You can skip the portal setup.
3. Copy the backup to the hub and run the restore command there.

```sh
scp starnest-YYYY-MM-DD.backup YOUR_USER@starnest.local:
ssh YOUR_USER@starnest.local
sudo /opt/homebridge/bin/node /opt/starnest/scripts/restore-backup.mjs starnest-YYYY-MM-DD.backup
```

Only one install, update or restore can run at a time. If another operation is in progress, wait for it to finish. Before replacing files, the restore checks the main bridge’s saved pairing identity, a Homebridge administrator account and any saved portal sign-in settings. If those checks fail, use another backup.

A successful restore clears remembered sessions and recovery codes on the destination. It moves any destination accessory cache, passkeys, device choices and photo selections absent from the backup into the recovery copy. If the files were restored but services failed to start, keep the recovery copy and check service status before attempting another restore. Sign in using the restored account. Check the existing bridge, rooms and automations in Apple Home before retiring the old card. Keep the old hub switched off.

The files replaced by the restore stay in `/var/lib/starnest-maintenance/before-restore-…`. If a file replacement fails, the script tries to put the originals back. If it reports a failed rollback, leave services stopped and keep that directory and any `.restoring-*` directories for recovery. They contain private credentials. Sudden power loss during replacement may require manual recovery.

## Replace the portal certificate

You never need to renew the certificate. The hub checks it every day and replaces it two months before it expires. Devices trust the hub’s authority, which lasts ten years, so they accept each new certificate.

- **Hubs installed with 1.0.0 or earlier** switch to this when they update to 1.2.5 or later. Their first certificate didn’t meet Apple’s requirements for iPhone and iPad. Devices that already trust the hub stay connected until the old certificate would have expired. The overview reminds you a month before that to set them up once more.
- **Hubs installed with 1.1.0 to 1.2.4** keep their certificate, which every device accepts, for its 820 days. The hub then replaces it, and each device needs to trust the hub once more.

If someone may have copied the hub’s private key, or the hub has a new IP address that you open directly, give it a new identity. Every device then has to trust it again. Passkeys keep working after that.

```sh
sudo bash /opt/starnest/scripts/portal-certificate.sh --renew
```
