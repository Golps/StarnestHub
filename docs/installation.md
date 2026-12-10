# Installation and operation

## Before installing

The current installers target an Orange Pi Zero-class Allwinner H3 board running ARMv7 Debian/Armbian. Verify the actual board before selecting an operating-system image. The runtime installer refuses unexpected board identities and architectures.

For a blank card, identify the board first. Armbian lists the Orange Pi Zero as community maintained. Use its board-specific 32-bit Debian image, verify the publisher’s download, and write it to a spare microSD with the imager’s read-back check enabled. Writing an image replaces the selected card. Keep an original Starling card separate. With power disconnected, insert the spare card, attach Ethernet and power up. Look up the wired client in your router’s DHCP table and use the OS publisher’s first-login procedure over local SSH. Replace initial credentials and reserve the hub’s address. [Orange Pi Zero images](https://armbian.com/boards/orangepizero) The repository does not contain an operating-system image, SSH credentials, Google session, TLS private key, or HomeKit pairing identity.

## Install the current bundle

Obtain the source from the [Starnest repository](https://github.com/Golps/Starnest-Community). Select the reviewed revision under **Code → Download ZIP**, or clone it with `git clone https://github.com/Golps/Starnest-Community.git`. Check the version in `release/release.json` at that revision.

The appliance download is an application bundle for an existing Linux system. In a checkout of the intended revision, the bundle, checksum and signature are under `release/`. For a first install, obtain the verification script and Ed25519 public key through a separately trusted channel. On a trusted computer with Node.js 22 or newer, verify the bundle before transferring it:

```sh
node scripts/verify-release.mjs release/starnest.tar.gz release/starnest.sig /path/to/trusted-release-signing.pub
```

Copy the verified archive, its signature, the trusted public key and verifier to a private staging directory on the hub via authenticated SSH. On an initial install, compare the transferred archive's SHA-256 with the verified copy on your computer. On a Mac use `shasum -a 256`; on Linux use `sha256sum`. Check hardware and networking before installing:

```sh
tr '\0' '\n' < /proc/device-tree/compatible
dpkg --print-architecture
ip -4 addr show dev end0
```

Look for the exact board identifier `xunlong,orangepi-zero`, architecture `armhf`, and an IPv4 address on Ethernet. Use a dedicated hub. These installers configure system services, networking and Homebridge and will briefly interrupt an existing bridge. For an existing installation, follow [Verify updates](#verify-updates) first.

From the private staging directory on a **new hub**, use a root shell:

```sh
install -d -m 0755 /opt/starnest /etc/starnest
install -m 0644 trusted-release-signing.pub /etc/starnest/release-signing.pub
tar -xzf starnest.tar.gz -C /opt/starnest
read -r -p "IPv4 address of the computer that will open the setup portal: " ADMIN_IP
bash /opt/starnest/scripts/install-runtime.sh
bash /opt/starnest/scripts/install-portal.sh "$ADMIN_IP"
bash /opt/starnest/scripts/install-video-security.sh
```

`ADMIN_IP` is your setup computer's LAN address. Reserve it until you finish enrollment. New Google Device Access installations can skip media and vault provisioning. Existing Accfactory installations that need local video or recorder feeds can also run `bash /opt/starnest/scripts/install-media.sh` as root. Provision storage separately before enabling local recording.

The runtime script installs Homebridge from its official signed Debian repository, checks the bundled Node.js major version, installs the pinned Google Nest SDM, Nest Accfactory and FFmpeg packages, verifies required codecs, and applies the reviewed camera-control policy. It can take several minutes. Do not interrupt it.

Starnest verifies the upstream SDM and FFmpeg npm tarballs against pinned SHA-512 digests, then prepares local packages with the reviewed dependencies. The package sources stay in `/var/lib/homebridge/.starnest-packages` so future npm operations can resolve them. Keep that directory when backing up Homebridge. Use the Starnest installer for updates to these plugins. Installing the stock SDM package directly restores its upstream dependency choices.

The portal installer creates a limited service account, local TLS certificate, allowed-host configuration, and hardened systemd service. It preserves existing Homebridge pairing identities and application state. The installer will restart Homebridge.

## First connection

On the setup computer specified by `ADMIN_IP`, open `https://starnest.local`. Review the hub certificate and complete the browser’s trust step yourself. Choose **Set up with a passkey**, then create and test a passkey. The portal requires sign-in after setup. Add another passkey or security key for recovery. If setup is interrupted, use the local administrator-shell recovery process in [security](security.md). Existing installations keep their current passkeys and password backup.

The certificate covers the installation-time hub IPv4 address and `starnest.local`; the video-security installer enables local IPv4 name resolution using Avahi. If the address changes, review and regenerate the certificate and allowed-host configuration. Do not disable certificate verification.

## Encrypted recording storage

Local recording requires an encrypted recording volume; RTSP is separate. Provisioning requires a dedicated, independently saved 32-byte recovery key, `cryptsetup`, and at least 230 GB of available storage. The one-time provisioner currently handles an **empty** recording library only and stops rather than replacing existing recordings. It preallocates 220 GB, verifies the recovery key, and installs fail-closed startup. Do not run it until a separate secure copy of the recovery key is available and the volume capacity is suitable for your card. The automated key remains on the same card, so it does not protect against theft of the card.

A trusted administrator can stage the independently saved key in a root-only temporary file on the hub and run `sudo bash /opt/starnest/scripts/provision-recordings-vault.sh /path/to/staged-recovery-key`. After successful setup, securely transfer the LUKS header backup from `/var/lib/starnest-vault/header-backup.bin` to a separate protected location, verify it, and remove the temporary staged key. Never commit or share the key. Keep the recovery key and header backup separately from the hub. See [security and encryption boundaries](security.md).

## Connect Google Device Access

Complete these steps once for your own hub. All cloud projects and credentials belong to your household. Keep the Starnest portal open in a separate tab.

1. Use the personal Google account that manages your home to register in the [Device Access Console](https://console.nest.google.com/device-access). Google charges a one-time, non-refundable US$5 registration fee. Google Workspace accounts are ineligible and the registered project owner cannot be changed.
2. Create a dedicated Google Cloud project. In that project enable **Smart Device Management API** and **Cloud Pub/Sub API**. Configure Google Auth Platform with an app name, contact email and **External** audience. If the consent screen requests scopes, add `https://www.googleapis.com/auth/sdm.service` and `https://www.googleapis.com/auth/pubsub`. In Testing add your account as a test user. For continuing use, switch the consent screen to **In production** and authorize again. Testing-mode grants with these scopes normally expire after seven days. Follow Google’s prompts for your personal-use project.
3. Under **Clients**, create a **Web application** OAuth client. Add the exact authorized redirect URI `https://www.google.com`. Keep the client ID and secret private. No public hostname or inbound connection to your hub is required. [Google’s setup guide](https://developers.google.com/nest/device-access/get-started)
4. In the Device Access Console create a project with that OAuth client ID and enable events. Copy the Device Access project UUID. The Google Cloud project ID is a different value.
5. In the same Cloud project create a Pub/Sub topic. Grant `sdm-publisher@googlegroups.com` (principal type **group**) the **Pub/Sub Publisher** role on that topic. In Device Access, edit the project’s Pub/Sub topic and enter `projects/YOUR_CLOUD_PROJECT/topics/YOUR_TOPIC`. In Cloud Pub/Sub create a **Pull** subscription on that exact topic. Copy its full name, `projects/YOUR_CLOUD_PROJECT/subscriptions/YOUR_SUBSCRIPTION`. The account granting access needs permission to read and consume the subscription. Review Google’s Pub/Sub pricing and billing requirements for your project. [Google’s event setup](https://developers.google.com/nest/device-access/subscribe-to-events)
6. In Starnest, choose **Connect account**. Enter the Device Access UUID, OAuth client ID and secret, and the full subscription name. Choose **Continue to authorization**, then **Open Google authorization**. Select your home and supported devices and grant both device and Pub/Sub access.
7. Google redirects to its homepage. Copy the entire address from the address bar, including the one-time code, and paste it into **Google return address** on your hub within 15 minutes. Keep this address private. Click **Verify and save connection**, then **Restart bridge** on the dashboard. A successful save confirms device discovery and access to the pull subscription. Event delivery still depends on the topic and publisher settings in step 5.

If Google reports a redirect mismatch, check the exact redirect URI on the OAuth client. If it rejects a test user, check the Cloud project's audience. If discovery is empty, authorize the home containing a supported device. If live video works but rings or motion are missing, verify that the subscription belongs to the topic linked in Device Access and that the publisher grant is present. To replace expired credentials, start again in **Manage connection**. Change device access or disconnect in [Google Partner Connections](https://nestservices.google.com/partnerconnections).

Device Access uses its own Homebridge platform. Select devices through Google; the local recorder, RTSP feeds and Accfactory accessory switches are specific to existing connections. HomeKit Secure Video depends on model, event delivery, Apple Home configuration and hub capacity. [Supported devices](https://developers.google.com/nest/device-access/supported-devices)

## Pair and select devices

Open the pairing panel and scan its QR code from Apple Home, or use the numeric setup code. Set recording preferences in Apple Home. Some camera integrations may require adding cameras individually using Apple Home’s accessory discovery.

On an existing Accfactory connection, use the switch beside a device to include it. Open its animated **HomeKit options** panel for supported extra controls, which default off. Changes save automatically and restart the bridge. Excluded devices remain in the dashboard inventory so they can be enabled again.

A hidden camera motion control does not disable its internal HKSV motion events. Test a real motion-triggered recording after pairing; installed codecs and discovered accessories alone do not establish successful video recording.

## Owner sign-in

Sign in once as the local owner to manage the hub and access recordings. Optional passkeys start off; enroll them at the trusted HTTPS hostname under **Sign-in & recording security**. The installer adds a protected short-lived local bridge authorization timer and keeps Homebridge login enabled. Existing accounts, recordings, and pairing identities are preserved. See [security](security.md) before disabling administrator-password fallback. No passkey is enrolled by the installer.

## Recording and RTSP

The optional media installer checks the official ARMv7 MediaMTX archive, installs a separate unprivileged recorder service, and adds the reviewed shared-output camera hook. It restarts Homebridge and the portal once. Both recording and RTSP remain off until enabled in settings. See [recording operation](recording.md) for storage, category, and performance limits.

## Runtime paths

| Path | Purpose |
|---|---|
| `/opt/starnest` | Reviewed application, installers, service source, and documentation |
| `/etc/starnest` | Host restrictions and TLS material |
| `/var/lib/starnest-portal` | Protected sessions and known-device inventory |
| `/var/lib/homebridge` | Homebridge account configuration, device state, and pairing data |
| `/var/lib/starnest-media` | Protected recorder settings, camera catalog, and RTSP credentials |
| `/var/lib/starnest-recordings` | Private MP4 recordings, thumbnails, previews, and metadata |
| `/var/lib/starnest-media-buffer` | Service-private 48 MiB memory mount; never a source or release input |
| `/var/lib/starnest-maintenance` | Maintenance backups from older installations |
| `/var/lib/homebridge/.starnest-plugin-originals` | Hash-checked plugin originals used for patching and rollback |

These state directories are not source or release inputs. Preserve them across application updates. Never upload their contents to GitHub.

## Inspect service health

```sh
systemctl status starnest-portal homebridge
```

Keep logs local: they can contain account and device details. The portal reports live bridge status and known accessories, but does not guarantee that every camera can stream concurrently on the target hardware.

## Rebuild

From the repository root:

```sh
npm test
npm run test:policy
npm run build
```

The build writes one current bundle, SHA-256 checksum, and manifest under `release/`. Rebuilding identical inputs produces identical archive bytes. The source-hash-checked camera policy must be reviewed before upgrading its pinned plugin version.

## Verify updates

Keep the previously trusted public key at `/etc/starnest/release-signing.pub`, root-owned and mode 0644. Never replace it automatically from a downloaded bundle. Use the installed verifier before extracting an update:

```sh
/opt/homebridge/bin/node /opt/starnest/scripts/verify-release.mjs starnest.tar.gz starnest.sig
```

A changed archive, malformed signature, or signature from another key is rejected. This manual verification does not install an automatic updater or prevent deliberate installation of an older signed version. Before updating, make a private, recoverable backup of the installed application and the state paths listed above, including pairing data and vault recovery material. After verification, extract the signed archive into a clean staging directory. During a maintenance window, replace only the application tree in /opt/starnest and rerun the runtime, portal and video-security installers. Rerun the media installer only on media-enabled hubs. Check service health, portal sign-in and one real accessory before retiring the old application tree. If an update fails, restore the previous application and its matching configuration from the backup. Signing a local build requires a separately protected Ed25519 private key via `STARNEST_RELEASE_SIGNING_KEY` and `npm run sign`; `npm run build` alone creates an unsigned archive.

Existing media installations upgrading to 0.5.6 must run `bash /opt/starnest/scripts/install-streaming-tls.sh` as root and restart `starnest-media`. It creates a separate streaming certificate without changing portal trust. External recorders must switch to the RTSPS address and trust that certificate. It is valid for ten years; renewal changes recorder trust and must be planned before expiry. No existing camera selections, recording settings or HomeKit pairing data need resetting.
