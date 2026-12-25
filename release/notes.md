## Starnest 1.2.1

A reliability update for the hub itself. Nothing changes in how you use it.

## What changed

- **The portal stays up.** A malformed request from any device on your network could stop it for a few seconds.
- **Recording cleans up reliably.** If the video of an old clip was missing, automatic cleanup and new recordings stopped until the recorder restarted. Leftovers of a deletion that lost power are now removed too.
- **Solved recording problems disappear.** A message such as “The streaming engine stopped; reconnecting” stayed on screen after the recorder had recovered.
- **A full card no longer blocks sign-in.** The hub signs you in even when it can’t save the session.
- **Interrupted updates free their space.** The downloaded files of an update that lost power stayed on the card.
- **Smaller downloads.** Updates are about a third smaller.

## Update

On 1.1.0 or later, open **Settings → Updates & backup → Check for updates**. On 1.0.0 or earlier, run the [one-time update](https://github.com/Golps/StarnestHub/blob/main/docs/installation.md#update-from-100) over SSH. Your account, passkeys and Apple Home pairing stay in place.

## New hub

1. Install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) on your computer.
2. Download **starnest.rpi-imager-manifest** below and open it. Choose **Starnest** and write your card.
3. Put the card in the Pi, plug it in, and open **http://starnest.local** on a phone or computer at home.

The [README](https://github.com/Golps/StarnestHub#install) covers every step, and other computers can still use the one-line command.

The card image is tested on ARM64 with real Raspberry Pi OS and Homebridge, including a power cut. Physical Pis, iPhone certificate trust, live Google consent and Apple Home pairing still need field testing.
