## Starnest 2.0.0

Starnest now runs on Nest Accfactory 1.0, the biggest update yet to the plugin behind hubs that connect cameras and other devices with a Nest or Google account.

## What changed

- **Steadier cameras.** Live views and recordings recover from lost video and clock changes, and interrupted streams reconnect more reliably.
- **Recording follows your choices.** Clips and new Apple Home recordings leave out what happened while recording was off, and an old browser tab can’t undo newer video settings or share a hidden camera again.
- **Newer foundation.** The update also moves the hub to Homebridge 2.6. Starnest checks this before it changes any plugin.
- **Your setup stays.** Your account, passkeys, device choices and Apple Home pairing carry over. Apple Home may choose new recording settings for a camera once.

Hubs that connect with Google Device Access keep the same Google plugin as before.

## Update

On 1.1.0 or later, open **Settings → Updates & backup → Check for updates**. On 1.0.0 or earlier, run the [one-time update](https://github.com/Golps/StarnestHub/blob/main/docs/installation.md#update-from-100) over SSH. If the update can’t finish, the previous version comes back by itself.

## New hub

1. Install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) on your computer.
2. Download **starnest.rpi-imager-manifest** below and open it. Choose **Starnest** and write your card.
3. Put the card in the Pi, plug it in, and open **http://starnest.local** on a phone or computer at home.

The [README](https://github.com/Golps/StarnestHub#install) covers every step, and other computers can still use the one-line command.

The card image and the update from the previous release are tested on ARM64 with real Raspberry Pi OS and Homebridge. Physical Pis, live cameras, iPhone certificate trust, live Google consent and Apple Home pairing still need field testing.
