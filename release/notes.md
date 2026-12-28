## Starnest 1.2.4

Makes your recording, microphone and sharing choices hold in cases where they could be missed.

## What changed

- **Off means off.** A late update about something that happened while recording was off can no longer start a clip once you turn recording back on. New Apple Home recordings also leave out video from that time.
- **Muting the microphone works right away.** Live views and recordings that are already running go silent too.
- **Older browser tabs can’t undo newer choices.** A page left open could turn recording back on, restore automatic deletion or share a hidden camera again. It now asks you to reload.
- **Damaged video costs less.** If part of a clip is damaged, Starnest tries again and then leaves out only that part. Before, everything after it was lost.
- **Existing recordings stay put.** If the recorder’s settings file goes missing, Starnest no longer deletes old clips automatically until you choose that again.
- **Backups and updates check first.** A damaged portal certificate is caught before a backup or restore, and a failed write during an update no longer damages network or portal settings.

## Update

On 1.1.0 or later, open **Settings → Updates & backup → Check for updates**. If you use recording or RTSP, live streams disconnect for a few minutes and a clip in progress can be lost. On 1.0.0 or earlier, run the [one-time update](https://github.com/Golps/StarnestHub/blob/main/docs/installation.md#update-from-100) over SSH. Your account, passkeys and Apple Home pairing stay in place.

## New hub

1. Install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) on your computer.
2. Download **starnest.rpi-imager-manifest** below and open it. Choose **Starnest** and write your card.
3. Put the card in the Pi, plug it in, and open **http://starnest.local** on a phone or computer at home.

The [README](https://github.com/Golps/StarnestHub#install) covers every step, and other computers can still use the one-line command.

The card image and the update from the previous release are tested on ARM64 with real Raspberry Pi OS and Homebridge, including the recorder and that another device on the network can find the bridge. Physical Pis, iPhone certificate trust, live Google consent and Apple Home pairing still need field testing.
