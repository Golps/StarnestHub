# Third-party notices

Starnest’s original code is distributed under the [MIT License](LICENSE). The following independent components retain their original licenses and ownership.

- **Homebridge** — installed from its official package repository; [project and license](https://github.com/homebridge/homebridge).
- **Nest Accfactory 0.4.4** — installed from npm; Includes [the upstream Apache-2.0 license](docs/homebridge-nest-accfactory-LICENSE.txt). The local camera-control policy modifies reviewed installed source and retains its original files for rollback. [Project](https://github.com/n0rt0nthec4t/homebridge-nest-accfactory).
- **Google Nest SDM for Homebridge 1.1.25** supplies the ISC-licensed source for the local 1.1.25-starnest.2 integration. Starnest updates the runtime dependencies, uses the Google SDM-specific client, shares OAuth with Pub/Sub, and redacts a configuration diagnostic. The installer retains the upstream license. [Upstream project](https://github.com/potmat/homebridge-google-nest-sdm) · [ISC license](docs/homebridge-google-nest-sdm-LICENSE.txt).
- **FFmpeg for Homebridge 2.2.2** — the local npm package pins the tar extractor to 8.1.7 and downloads the upstream platform binary; FFmpeg and its included codecs retain their respective licenses. [Project](https://github.com/homebridge/ffmpeg-for-homebridge).
- **MediaMTX 1.21.3** — downloaded separately from its official release and verified against a pinned SHA-256 checksum; MIT license. Full license: [docs/MediaMTX-LICENSE.txt](docs/MediaMTX-LICENSE.txt). [Project](https://github.com/bluenviron/mediamtx).
- **SimpleWebAuthn server 14.0.3** — pinned and bundled locally for WebAuthn verification; MIT license with dependency notices retained in [portal/vendor/webauthn.LICENSE](portal/vendor/webauthn.LICENSE). Dependency versions and integrity hashes are recorded in `runtime/webauthn-dependency.json`. [Project](https://github.com/MasterKale/SimpleWebAuthn).
- **Avahi** — installed separately from Debian for local hostname advertisement; retains its upstream licenses. [Project](https://avahi.org/).
- **QR Code Generator for JavaScript 1.4.4** — vendored in `portal/vendor/qrcode.cjs`; copyright Kazuhiko Arase, MIT license. The complete license is included in [portal/vendor/qrcode.LICENSE](portal/vendor/qrcode.LICENSE). QR Code is a registered trademark of DENSO WAVE INCORPORATED.

The hub fetches model photographs directly from Google on first use. The source repository and release bundle contain the model mappings, public URLs, verification hashes and framing instructions. Their source pages include [camera and doorbell specifications](https://support.google.com/googlehome/answer/9259110), [thermostat specifications](https://support.google.com/googlehome/answer/9230098) and the [Google Store](https://store.google.com/). Google retains rights in the photographs, including versions with backgrounds removed. The Starnest MIT license covers the project’s own code and artwork. The Home/Away house, weather artwork and interface symbols are project assets. Google, Nest, Apple, HomeKit and Starling are names of their respective owners. Starnest is an independent interoperability project.

## Allo

The local portal includes the unmodified [Allo variable webfont](https://github.com/joshpuckett/allo/tree/0a42757c6cfa40a59d55f09f85ec342d9fb77877) by Josh Puckett. The [SIL Open Font License 1.1](portal/public/fonts/OFL.txt) includes the Allo and Inter copyrights.
