## Starnest 1.2.9

Nest devices no longer stop updating in Apple Home after the hub renews its Google sign-in.

## What changed

- **Live updates keep working.** On hubs that connect through Accfactory, device updates could stop when the hub renewed its Google access, and only a Homebridge restart brought them back. Accfactory 0.4.6 fixes this.
- **Safer logs.** Failed sign-ins no longer write raw errors or sign-in responses to debug logs, so they can’t end up in logs you share for support.
- **Updated installer part.** The tool that unpacks FFmpeg moves to a version without two publicly reported security flaws.

Hubs that use Google Device Access keep the same connection. The first two fixes don’t affect them.

## Update

On 1.1.0 or later, open **Settings → Updates & backup → Check for updates**. Cameras go offline while Homebridge restarts. If you use Starnest recording or RTSP, live streams disconnect for a few minutes and a clip in progress can be lost. On 1.0.0 or earlier, run the [one-time update](https://github.com/Golps/StarnestHub/blob/main/docs/installation.md#update-from-100) over SSH. Your account, passkeys and Apple Home pairing stay in place. Coming from 1.2.4 or earlier, you also get the [certificate changes in 1.2.5](https://github.com/Golps/StarnestHub/releases/tag/1.2.5). Make a new backup afterwards.

## New hub

1. Install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) on your computer.
2. Download **starnest.rpi-imager-manifest** below and open it. Choose **Starnest** and write your card.
3. Put the card in the Pi, plug it in, and open **http://starnest.local** on a phone or computer at home.

The [README](https://github.com/Golps/StarnestHub#install) covers every step, and other computers can still use the one-line command.

The card image and the update from the previous release are tested on ARM64 with real Raspberry Pi OS and Homebridge, including the recorder and that another device on the network can find the bridge. Physical Pis, live Google consent and Apple Home pairing still need field testing.
