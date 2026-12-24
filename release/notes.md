## Install Starnest 1.1.0

Put Raspberry Pi OS Lite on a card, connect to the Pi over SSH and run:

```sh
curl -fsSLo pi https://raw.githubusercontent.com/Golps/StarnestHub/main/install && sh pi
```

Then open **https://starnest.local** and follow the setup. The [installation guide](https://github.com/Golps/StarnestHub/blob/1.1.0/docs/installation.md) covers every step.

## Already running Starnest?

Run the [one-time update](https://github.com/Golps/StarnestHub/blob/1.1.0/docs/installation.md#update-from-100) over SSH. Your account and Apple Home pairing stay in place. From then on, update from **Settings**.

To use the portal on an iPhone or iPad, a hub set up on 1.0.0 or earlier also needs a [new certificate](https://github.com/Golps/StarnestHub/blob/1.1.0/docs/installation.md#renew-the-portal-certificate).

## What changed

- **Outages.** Google devices and events come back on their own after an outage. The overview says whether the internet, Google or your sign-in is the problem, and what to do next.
- **Updates.** Update from Settings. If an update fails or the power goes out, the previous version returns.
- **Backups.** Download an encrypted backup and move to a new hub without pairing again.
- **iPhone and iPad.** New hubs create a certificate that follows Apple’s rules, with trust steps on the sign-in page.
- **Recordings.** Filter by day, step between clips, and download or delete from the viewer.
- **Sign-in.** You stay signed in while you use the portal, for up to 8 hours.
- **No release keys.** The installer and updater download from this repository and check that the file arrived intact.

Google [retires the Nest app on January 25, 2027](https://github.com/Golps/StarnestHub/blob/1.1.0/README.md#googles-changes-on-january-25-2027). Check how it affects older cameras.

Tested on simulated hubs. Physical Pis, iPhone certificate trust, live Google consent and Apple Home pairing still need field testing.
