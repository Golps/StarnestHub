## Starnest 2.0.0

Starnest now runs on Nest Accfactory 1.0, the biggest update yet to the plugin behind hubs that connect cameras and other devices with a Nest or Google account.

## What changed

- **Steadier cameras.** Live views and recordings recover from lost video and clock changes, and interrupted streams reconnect more reliably.
- **Faster recordings.** Long recording lists load faster, and a camera that is offline no longer delays the others when the hub starts.
- **Safer recordings.** Starnest keeps the footage it already has when storage runs low, a camera drops out or the hub restarts in the middle of a clip.
- **Safer backups and updates.** A restore checks that the backup’s Apple Home identity is complete, and puts everything back if a step fails. An update also checks that the recorder starts again, and returns to the previous version if it doesn’t.
- **Your settings are respected.** Updates keep the bridge name and sign-in time you chose, and recording counts stay current while you browse.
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
