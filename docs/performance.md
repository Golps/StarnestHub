# Camera performance and reliability

Starnest's camera patches target repeated work and live-video startup without changing HomeKit pairing, device inclusion, recording parameters or Google account configuration.

## Device Access snapshots

The SDM plugin uses event images when available for the camera model and can show a placeholder between events. A faster poll cannot create an on-demand image the API does not provide. If an Apple Home tile shows an old timestamp, open live view and compare it with a recent camera event in Google Home. Those checks distinguish live connectivity from image availability. [Plugin snapshot FAQ](https://github.com/potmat/homebridge-google-nest-sdm#faq)

## Existing Accfactory snapshots

Accfactory 1.0 shares and cancels snapshot requests by itself, so Starnest no longer changes how it fetches images. Apple still decides its thumbnail request schedule; device wake-up and Google response time are outside this bridge's control.

## Live video

Starnest leaves live video and both recording pipelines of Accfactory unchanged. The reviewed camera policy only hides the optional motion and light controls and, with recording installed, connects the camera to the local recorder.

## Verification

`npm test` exercises snapshot coalescing, freshness expiry, failure recovery, timeout cancellation, capacity/byte limits and late results. `npm run test:policy` checks the pinned public source, every state an earlier release can have left behind, a reinstalled plugin, syntax, source drift refusal and byte-for-byte unchanged recording code.

Before modifying the installed integration, the policy checks original source hashes against the reviewed 1.0.0 version. Original modules remain in the local plugin backup directory. Unknown source modifications cause a refusal rather than an overwrite. A failed update puts the previous plugins back by itself.

Homebridge already has automatic service restart on failure. No arbitrary periodic restart, overclock, forced permanent camera connection or increased event polling is introduced. These would add load or disrupt recording without evidence of benefit.
