## Starnest 2.0.0

Starnest now runs on Nest Accfactory 1.0, the biggest update yet to the plugin behind hubs that connect cameras and other devices with a Nest or Google account.

## What changed

- **Steadier cameras.** Live views and recordings recover from lost video and clock changes, and interrupted streams reconnect more reliably.
- **Google Home sign-in.** Hubs that connect cameras through Accfactory can now sign in without home.nest.com, which Google retires on January 25, 2027. Open **Settings → Nest connection → Reconnect your Google account**. You need a Mac with macOS 14 or later once. The hub checks the new sign-in with Google before it replaces the old one. The plugin’s developer still calls this sign-in experimental.
- **Newer foundation.** The update also moves the hub to Homebridge 2.6. Starnest checks this before it changes any plugin.
- **Your setup stays.** Your account, passkeys, device choices and Apple Home pairing carry over. Apple Home may choose new recording settings for a camera once.

Hubs that connect with Google Device Access keep the same Google plugin as before.

## Update

On 1.1.0 or later, open **Settings → Updates & backup → Check for updates**. If you use recording or RTSP, live streams disconnect for a few minutes and a clip in progress can be lost. On 1.0.0 or earlier, run the [one-time update](https://github.com/Golps/StarnestHub/blob/main/docs/installation.md#update-from-100) over SSH. If the update can’t finish, the previous version comes back by itself.

## New hub

1. Install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) on your computer.
2. Download **starnest.rpi-imager-manifest** below and open it. Choose **Starnest** and write your card.
3. Put the card in the Pi, plug it in, and open **http://starnest.local** on a phone or computer at home.

The [README](https://github.com/Golps/StarnestHub#install) covers every step, and other computers can still use the one-line command.

The card image and the update from the previous release are tested on ARM64 with real Raspberry Pi OS and Homebridge. Physical Pis, live cameras, Google Home sign-in with a real account, iPhone certificate trust, live Google consent and Apple Home pairing still need field testing.
