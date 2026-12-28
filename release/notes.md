## Starnest 1.2.5

The hub now looks after its own certificate, so you never need the terminal for it.

## What changed

- **Automatic renewal.** The hub checks its certificate every day and replaces it before it expires. Devices that trust the hub accept the new one by themselves.
- **Older hubs meet Apple’s requirements.** Hubs installed with 1.0.0 or earlier had a certificate that falls short of what Apple asks for. This update replaces it, so you can set up an iPhone or iPad. Devices that already trust the hub stay connected, and passkeys keep working.
- **Shorter steps.** **Settings → Stop the browser warning** opens the steps for the device you’re using. Comparing the fingerprint is now an optional check.

Each device still needs to trust the hub once. Apple doesn’t let a hub do that for you. If your hub was installed with 1.0.0 or earlier, Starnest reminds you a month before the old certificate would have expired to set up those devices once more. Hubs installed with 1.1.0 to 1.2.4 keep their certificate, which works everywhere, until 2029. Each device then needs to trust the hub once more.

## Update

On 1.1.0 or later, open **Settings → Updates & backup → Check for updates**. If you use recording or RTSP, live streams disconnect for a few minutes and a clip in progress can be lost. On 1.0.0 or earlier, run the [one-time update](https://github.com/Golps/StarnestHub/blob/main/docs/installation.md#update-from-100) over SSH. Your account, passkeys and Apple Home pairing stay in place. Make a new backup afterwards.

## New hub

1. Install [Raspberry Pi Imager](https://www.raspberrypi.com/software/) on your computer.
2. Download **starnest.rpi-imager-manifest** below and open it. Choose **Starnest** and write your card.
3. Put the card in the Pi, plug it in, and open **http://starnest.local** on a phone or computer at home.

The [README](https://github.com/Golps/StarnestHub#install) covers every step, and other computers can still use the one-line command.

The card image and the update from the previous release are tested on ARM64 with real Raspberry Pi OS and Homebridge, including the recorder and that another device on the network can find the bridge. Physical Pis, live Google consent and Apple Home pairing still need field testing.
