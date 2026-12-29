# Local owner access

Starnest has no hosted account service. Owner sign-in is checked on the hub. One verified owner session authorizes administration and recordings; opening the library does not ask for a second sign-in.

If password-free dashboard access is enabled and no passkey is enabled, visitors can view the overview. Enabling a passkey requires sign-in for the whole portal. Visitors cannot retrieve HomeKit pairing codes or change device/account/access settings, open the recording library, retrieve thumbnails or previews, play/download/delete video, change recording settings, obtain RTSP credentials, or enroll/remove passkeys without an owner session.

<p align="center"><img src="assets/owner-security.png" width="360" alt="Owner sign-in methods and recovery options"></p>

## First setup

A new hub belongs to the first person on the home network who opens it and chooses a password, as with Homebridge or Home Assistant. Until then, anyone on that network could claim it, so set it up as soon as it is ready. Requests from outside the hub's own subnet are refused before and after setup. Once an owner exists, setup cannot run again.

`http://starnest.local` serves one static page that explains the browser's certificate warning. It has no API, sets no cookies and accepts no input. Everything else uses HTTPS. While a new card installs Starnest, the same address shows the progress instead.

The ready-made card image is Raspberry Pi OS Lite with one added service. It contains no Starnest code, accounts or keys. The Pi creates its own SSH and portal keys when it first starts, and downloads the installer and release from the Starnest repository over HTTPS. Raspberry Pi Imager checks the image against the checksum in the Starnest card file.

## Sign-in choices

**iCloud Keychain**, **Google Password Manager**, and **Hardware security key** are off until the owner enrolls a credential in **Settings → Sign-in & recovery**. Enrollment requires recent owner verification. After selecting a new method, select **Create passkey** to open the browser’s device-verification prompt. The method turns on only after enrollment is verified. Setup errors appear in the same dialog. When you open the portal by IP address, follow the link to its local hostname to create a passkey. Browser and operating-system choices determine which platform passkey provider is offered; Starnest does not force an Apple or Google provider. The provider labels are organizational labels, not hardware attestations. FIDO2 security keys must support a PIN or biometric verification.

The hub stores public keys, credential counters and local labels. Biometric data and private passkeys are not sent to Starnest. A platform provider may sync your passkey through your existing iCloud or Google account; this is separate from Starnest. Hardware keys can operate without cloud synchronization.

Open **https://starnest.local** and trust the hub's existing certificate before enrollment. WebAuthn needs a stable domain and secure origin; the numeric IP address can still be used for administrator-password sign-in. The local hostname installer announces IPv4 only, does not create an internet tunnel, and preserves the existing system hostname.

## Sessions and fallback

Owner sessions expire after 15 minutes without activity, after eight hours at most, and on portal restart. Only use of the page or a playing clip counts as activity. They use random, server-side session identifiers in secure, HttpOnly, SameSite cookies. Challenges expire after three minutes and are single-use; origin, relying-party identity, signature, counter and user-verification checks are enforced. Security changes require an owner verification from the last five minutes. Disabling a method or removing a key revokes its active sessions.

New hubs start with a password of at least 8 characters, and passkeys can be added to it or replace it. Enabling password backup requires a successful administrator password check. On older hubs, sign in with the administrator password before removing the last active passkey. Hubs first set up with a passkey on 1.1.0 or earlier have no usable administrator password; use a second passkey or the trusted local recovery process instead. The dashboard's password-free mode cannot produce an owner session. If password fallback is enabled, its strength depends on the administrator password. Hubs set up before 1.2.0 may have a very short one.

For stronger protection, enroll and test passkeys on the devices you intend to use, keep an independently accessible second passkey or hardware key for recovery, then turn **Administrator password backup** off. The hub requires a successful passkey sign-in before allowing that change, and prevents removing the last active key while fallback is off. When password fallback is off, the portal requires a passkey for the dashboard as well as protected controls. Existing password sessions and password-free overview access cannot bypass this protection. The portal warns before disabling the password backup. If the password or every key is lost, use a trusted administrator shell on the hub to run `sudo python3 /opt/starnest/scripts/create-recovery-code.py`. Enter the resulting one-time code on the sign-in page within ten minutes, then choose a new password, or add a new passkey on a hub without password backup. Only a local root administrator can create the code; there is no unauthenticated network reset. The code unlocks the existing data and does not erase recordings or old passkeys. Do not disable the backup until you have tested another recovery method.

## Local bridge delegation

Homebridge's own login remains enabled and its administration API stays on loopback. A root-owned timer refreshes a four-minute local service token every two minutes, using the existing Homebridge signing key without copying it into the portal. The token lives in a protected memory-backed runtime directory and is never returned to the browser. The portal uses it only after owner verification. No administrator password is stored for passkey sign-in.

## Updates from the portal

The owner can start an update after a sign-in from the last five minutes. The portal has no rights to install anything. It writes an empty request file, and a root service then runs the [updater](installation.md#update-a-hub). The updater accepts only the latest release from the Starnest repository on GitHub, downloaded over HTTPS, with a matching checksum and a higher version than the installed one. A compromised portal could trigger that update, but could not choose or change what is installed.

## Backups

The backup is encrypted on the hub with AES-256-GCM and a key derived from your passphrase with scrypt. The bridge prepares its own part as a temporary file on the hub. The backup holds everything needed to take over the hub, including the Google refresh token, the HomeKit identity and the portal’s private key. Treat the file and its passphrase like the hub itself. Saved sessions and recovery codes are left out.

## Portal certificate

The hub has its own certificate authority, because iPhone and iPad offer full trust only to authorities. Devices trust that authority once. It lasts ten years and signs the portal’s certificate, which the hub replaces every year without help. The authority is limited to `starnest.local` and the hub’s address, so a stolen hub key can’t vouch for other sites on devices that trust it. The public certificate can be downloaded before sign-in, because a phone needs it before it can open the portal safely. During an update, everyone on the home network can also see its step, version and timing without signing in. Error details need a sign-in. To rule out a tampered certificate download, compare its fingerprint with a device that is already signed in, with the installer’s output or with the screen of a hub that started from the ready-made card. Hubs installed with 1.0.0 had an unrestricted certificate. The update to 1.2.5 uses it once to vouch for the new authority on devices that trust it, then deletes its key. Backups made before that update still contain the old key.

## Encryption boundaries

HTTPS protects portal traffic. Recording storage can be provisioned as a preallocated LUKS2 volume. When provisioned, saved clips, previews, thumbnails, pending segments, and per-clip metadata reside inside it. Recording is disabled if encrypted storage is unavailable. The RAM buffer is separate. The automatic unlock key is stored on the system drive. Someone with that key and the recording volume, or access to an unlocked hub, can recover the recordings. Device inventory and service settings outside the recording volume are not encrypted by this feature.

The volume reserves its provisioned size (10–220 GB) on disk even when empty, and filesystem overhead and the 5 GB operating reserve reduce space available for clips. Keep the independent recovery key and LUKS header backup somewhere secure and separate from the hub. To restore automatic unlocking after loss of the local key, a trusted administrator can securely transfer the independently saved recovery key to the hub and install it as `/etc/starnest/recordings.key` with root ownership and mode 0600, then start the recording service. Verify the recovery key before replacing a working key. The separate LUKS header backup is for header damage; restoring an old header can change key-slot state and needs careful review. Losing both unlock methods can make recordings unrecoverable.

External streaming is separately enabled and uses password-protected RTSPS over TCP 8322. Plain RTSP is bound only to loopback for the internal publisher, even when export is enabled. Recorders must support RTSPS and validate the separate streaming certificate; download it from the owner-protected camera connection details. The recorder service can read only its streaming identity, not the portal TLS private key. Keep export off when unused. Root access and appliance credentials remain sensitive. Never forward the portal, SSH or RTSP ports to the internet.

## Availability and release integrity

The portal permits up to 64 TCP connections overall and 16 per address, with 48 simultaneous requests overall and 12 per address. Each address has a burst allowance of 90 requests replenished at 180 requests per minute. Signed-in owner requests for recordings don’t use up that allowance. Idle connections time out. Password attempts remain limited to 12 per ten minutes per address; address records and saved sessions are bounded. These limits reduce resource exhaustion but do not prevent a hostile network from denying service.

Hubs and new installations trust the Starnest repository on GitHub. Downloads use HTTPS, and a SHA-256 checksum catches damaged files. Releases carry no separate signature, so anyone who controls that GitHub account could publish an update that hubs accept. Nothing installs by itself: the owner starts every update. Maintainers should protect the account with two-factor authentication. The updater refuses older versions. None of this provides secure boot or protection after root compromise.
