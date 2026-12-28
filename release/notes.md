## Starnest 1.2.6

The hub does less work while your cameras are idle, which leaves more room for Apple Home recordings.

## What changed

- **Camera sound is decoded only when something uses it.** The hub used to decode the sound of every camera all day if Apple Home recording was on. It now waits for a live view or recording that needs the sound. Small boards with several cameras gain the most. Sound and video quality stay the same.

On a small board, some Apple Home recordings can still time out, because the hub also converts their video. We haven’t measured how many this update prevents on a real hub yet.

## Update

On 1.1.0 or later, open **Settings → Updates & backup → Check for updates**. Cameras go offline while Homebridge restarts. If you use Starnest recording or RTSP, live streams disconnect for a few minutes and a clip in progress can be lost. On 1.0.0 or earlier, run the [one-time update](https://github.com/Golps/StarnestHub/blob/main/docs/installation.md#update-from-100) over SSH. Your account, passkeys and Apple Home pairing stay in place. Coming from 1.2.4 or earlier, you also get the [certificate changes in 1.2.5](https://github.com/Golps/StarnestHub/releases/tag/1.2.5). Make a new backup afterwards.

## New hub

1. Install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) on your computer.
2. Download **starnest.rpi-imager-manifest** below and open it. Choose **Starnest** and write your card.
3. Put the card in the Pi, plug it in, and open **http://starnest.local** on a phone or computer at home.

The [README](https://github.com/Golps/StarnestHub#install) covers every step, and other computers can still use the one-line command.

The card image and the update from the previous release are tested on ARM64 with real Raspberry Pi OS and Homebridge, including the recorder and that another device on the network can find the bridge. Physical Pis, live Google consent and Apple Home pairing still need field testing.
