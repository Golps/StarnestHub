## Starnest 1.2.3

A reliability update for recording, camera startup and your settings.

## What changed

- **Recordings survive interruptions.** If the hub restarts or a clip can’t be finished, Starnest keeps the saved pieces and tries again. At a storage limit, it saves a shorter clip instead of losing it.
- **Automatic cleanup is safer.** A recording with a missing size could make Starnest delete other clips while there was plenty of space.
- **Offline cameras no longer hold up the others.** One could keep a working camera from starting.
- **The recordings page is lighter.** Loading older clips keeps your place, previews out of view are unloaded, and counts and warnings stay current.
- **Updates keep your choices.** They no longer reset the bridge name or how long you stay signed in.
- **Older device settings work.** The dashboard now loads on hubs that save them in an earlier format, and saving never overwrites them.
- **Restores and rollbacks are safer.** Restoring a backup checks it first and puts the old files back if replacing them fails. A failed update returns to the previous version more reliably.

## Update

On 1.1.0 or later, open **Settings → Updates & backup → Check for updates**. If you use recording or RTSP, live streams disconnect for a few minutes and a clip in progress can be lost. On 1.0.0 or earlier, run the [one-time update](https://github.com/Golps/StarnestHub/blob/main/docs/installation.md#update-from-100) over SSH. Your account, passkeys and Apple Home pairing stay in place.

## New hub

1. Install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) on your computer.
2. Download **starnest.rpi-imager-manifest** below and open it. Choose **Starnest** and write your card.
3. Put the card in the Pi, plug it in, and open **http://starnest.local** on a phone or computer at home.

The [README](https://github.com/Golps/StarnestHub#install) covers every step, and other computers can still use the one-line command.

The card image and the update from the previous release are tested on ARM64 with real Raspberry Pi OS and Homebridge, including the recorder and that another device on the network can find the bridge. Physical Pis, iPhone certificate trust, live Google consent and Apple Home pairing still need field testing.
