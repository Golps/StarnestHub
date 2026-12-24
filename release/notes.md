## Starnest 1.2.0

Setting up a hub no longer needs a terminal.

1. Install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) on your computer.
2. Download **starnest.rpi-imager-manifest** below and open it. Choose **Starnest** and write your card.
3. Put the card in the Pi, plug it in, and open **http://starnest.local** on a phone or computer at home.

The [README](https://github.com/Golps/StarnestHub#install) covers every step, and other computers can still use the one-line command.

## Already running Starnest?

On 1.1.0, open **Settings → Updates & backup → Check for updates**. On 1.0.0 or earlier, run the [one-time update](https://github.com/Golps/StarnestHub/blob/main/docs/installation.md#update-from-100) over SSH. Your account, passkeys and Apple Home pairing stay in place.

## What changed

- **Ready-made card.** The image starts the hub, shows its progress at starnest.local and always installs the latest release.
- **Simpler first setup.** The first person who opens a new hub on the home network chooses its password. It no longer has to be the computer you installed from. Passkeys are in Settings.
- **The browser warning is explained** before you see it, at http://starnest.local.
- **Forgotten passwords.** A recovery code now lets you choose a new password.
- **Changed addresses.** The portal keeps working when your router gives the hub a new address.
- **Interrupted installations** continue by themselves, even if a newer release came out in the meantime.

The card image is tested on ARM64 with real Raspberry Pi OS and Homebridge, including a power cut. Physical Pis, iPhone certificate trust, live Google consent and Apple Home pairing still need field testing.
