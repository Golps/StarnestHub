# Camera performance and reliability

Starnest's camera patches target repeated work and live-video startup without changing HomeKit pairing, device inclusion, recording parameters or Google account configuration.

## Device Access snapshots

The SDM plugin uses event images when available for the camera model and can show a placeholder between events. A faster poll cannot create an on-demand image the API does not provide. If an Apple Home tile shows an old timestamp, open live view and compare it with a recent camera event in Google Home. Those checks distinguish live connectivity from image availability. [Plugin snapshot FAQ](https://github.com/potmat/homebridge-google-nest-sdm#faq)

## Existing Accfactory snapshots

`runtime/camera-performance.mjs` coordinates requests per connection and camera. Concurrent requests share one upstream operation. Completed images may be reused for 500 ms, with at most 4 MiB of retained images and 32 entries. Images are in process memory only. No stale-on-error fallback is introduced.

The existing seven-second overall deadline now aborts HTTP snapshot requests, stops further waiting for a Google image notification and clears timers. A Google command already sent may finish on the transport's own timeout; cancellation does not revoke that command. The Google notification waiter is removed on success, failure or cancellation. Errors and empty responses are not cached. A late completion cannot overwrite a subsequent successful request.

Snapshot callback exceptions are handled so HomeKit gets an explicit error instead of an abandoned request. Apple still decides its thumbnail request schedule; device wake-up and Google response time are outside this bridge's control.

## Live video

The reviewed camera policy adds `-probesize 131072 -analyzeduration 1000000` to the live H.264 input only. This avoids unnecessary default probing for a stream whose framing is already known. Recording input inspection, recording encoding, HKSV pre-roll, audio and transport jitter/reconnect policies are unchanged. The normal live video path continues to copy compatible H.264 rather than re-encode it.

A synthetic 320x180 15 fps H.264 test on the target board measured first output at 3264 ms with previous defaults and 1206 ms with bounded probing. Both produced valid MPEG-TS packets. This isolates video input startup; it does not measure Google connection setup, encrypted HomeKit transport, audio startup, battery-camera wake-up or the Apple Home UI.

## Camera sound

Accfactory 0.4.4 decodes the sound of every WebRTC camera on arrival. A camera with Apple Home recording switched on streams all day, so this work never stops, even when nothing plays or records the sound. `runtime/camera-audio.mjs` keeps the Opus packets instead and decodes them for each live view or recording that uses sound. The format, timing and quality those outputs get are unchanged.

On an Orange Pi Zero, decoding one 20 ms packet of synthetic speech took about 2 ms, or up to 40% of a processor core for four cameras. This saves the idle work only. Apple Home recordings are still encoded in software, so a small board can fall behind when several cameras record at once.

## Verification

`npm test` exercises snapshot coalescing, freshness expiry, failure recovery, timeout cancellation, capacity/byte limits and late results. `npm run test:policy` checks the pinned public source, every state an earlier release can have left behind, a reinstalled plugin, syntax, source drift refusal and byte-for-byte unchanged recording code.

Before modifying the installed integration, the policy checks original source hashes against the reviewed 0.4.4 version. Original modules remain in the local plugin backup directory. Unknown source modifications cause a refusal rather than an overwrite. A failed update puts the previous plugins back by itself.

Homebridge already has automatic service restart on failure. No arbitrary periodic restart, overclock, forced permanent camera connection or increased event polling is introduced. These would add load or disrupt recording without evidence of benefit.
