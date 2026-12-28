## Starnest 1.2.2

Fixes new Raspberry Pi hubs that Apple Home couldn’t find.

## What changed

- **Apple Home finds your hub.** On a new Raspberry Pi, a Starnest setting stopped the bridge from announcing itself on your network. The QR code was right, but the Home app couldn’t find the hub to pair with. Installing this update corrects the setting.

If your hub already works in Apple Home, nothing changes.

## Update

On 1.1.0 or later, open **Settings → Updates & backup → Check for updates**, then add the bridge to Apple Home again. On 1.0.0 or earlier, run the [one-time update](https://github.com/Golps/StarnestHub/blob/main/docs/installation.md#update-from-100) over SSH. Your account, passkeys and Apple Home pairing stay in place.

## New hub

1. Install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) on your computer.
2. Download **starnest.rpi-imager-manifest** below and open it. Choose **Starnest** and write your card.
3. Put the card in the Pi, plug it in, and open **http://starnest.local** on a phone or computer at home.

The [README](https://github.com/Golps/StarnestHub#install) covers every step, and other computers can still use the one-line command.

The card image and the update from the previous release are tested on ARM64 with real Raspberry Pi OS and Homebridge, including that another device on the network can find the bridge. Physical Pis, iPhone certificate trust, live Google consent and Apple Home pairing still need field testing.
