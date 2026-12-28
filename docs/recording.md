# Local recordings and RTSP

## Choose what gets saved

After installing the optional media service, open **Settings → Recording & RTSP settings**. The **Recording**, **RTSP**, and **Storage** tabs keep these tasks separate. Enable **Local recording** and select a camera. Choose **Selected activity** or **Continuous**. **Cancel** discards edits in that camera panel. Choose **Done** to stage the changes, then **Save changes** to apply them on the hub.

Selected activity saves a clip when any chosen category arrives from the Nest integration. Activity labels vary by camera. “All motion” includes general movement. Starnest uses Google’s event labels and records new video locally. It never downloads your existing Google or Apple recording history.

An approximately 30-second rolling memory buffer provides up to eight seconds before and after the event. Actual segment boundaries follow camera keyframes. Late classification, camera startup, offline periods, or resource pressure can shorten pre-roll; affected clips are labelled. Overlapping event triggers merge, up to two minutes per clip. Continuous recording creates approximately one-minute clips.

Cameras must remain included in Apple Home so the native integration keeps their shared connection available. Recording does not add a second Google login or change HomeKit pairing. Nest service access still needs internet connectivity.

<p align="center"><img src="assets/video-settings.png" width="760" alt="Video settings with Recording, RTSP and Storage tabs"></p>

*Settings preview uses demonstration devices.*

## Storage behavior

Recording requires a provisioned encrypted volume. Its automatic unlock key is stored on the system drive. Taking both that drive and the recording volume gives access to the clips. The volume is preallocated and reserves its capacity even when empty. [Setup and recovery](security.md).

- Both recording and RTSP masters start **off**. Per-camera feeds and recording also start off.
- **Automatically overwrite oldest clips** starts **on** for a new, empty library. If the recorder settings file is missing and the vault contains recordings or pending clips, overwrite starts **off**. Review your storage settings before turning it back on. The oldest clips are removed first when approaching the configured budget or system reserve.
- With overwrite **off**, automatic age deletion is also off. Recording pauses as storage approaches its limit; existing clips are preserved. Delete or download clips and free space to resume.
- The initial budget is **220 GB**, adjustable from 1 to 220 GB. At least **5 GB** stays free inside the recording volume; pending recordings, filesystem overhead and finalization also need space, so usable clip storage is below the selected budget. The provisioner separately requires 10 GB of free system space after reserving the volume.
- **Keep clips (days)** set to **0** means retain until the storage limit. A positive age is enforced only while overwrite is enabled.

Video is copied as H.264 into MP4 without lowering source video quality; supported audio is encoded as mono AAC at 32 kbit/s. Camera bitrate, activity level, and selected cameras determine storage use. Event-only recording saves space and reduces microSD wear without another video compression pass. Continuous recording keeps camera connections active and writes much more data.

## Browse and export

Owner sign-in protects the library, thumbnails, previews, playback and downloads even when dashboard password-free access is enabled. A passkey sign-in unlocks the dashboard and recordings together. See [security](security.md).

Open **Recordings** to browse clips by day. Select **Activity** to filter events. Changes appear immediately. Choose **Done** to close the list or **Clear** to remove activity filters. Loading older clips pauses automatic refresh until you select **Refresh** or change a filter. Filter by camera and any combination of activities (for example, People + Animals), play clips with seeking, download the original MP4, or explicitly delete a clip.

New event clips keep the event offset, so a detection eight seconds into a recording starts its preview at second eight. The still image is also taken near the event. Existing clips without event-offset metadata retain their original previews.

Each saved clip has a still image and, when generation succeeds, an up-to-eight-second silent MP4 preview starting at the detected event. Previews are 320 pixels wide at six frames per second; original clips retain their source quality. At most two visible previews play at once. They pause when the page is hidden, while the full player is open, or when reduced motion is preferred. Preview generation failure leaves the still image available.

## Use an external recorder

In the **RTSP** tab, enable the master and the feed for a selected camera, then save. Open that camera’s details and choose **Show connection details** to reveal or copy its password-bearing address. Local recording does not require the RTSP export switch; activity filters appear only in recording settings. Treat that address as a credential. The feed opens on demand when an authenticated recorder connects using RTSPS over TCP port 8322. Plain RTSP port 8554 is always loopback-only for internal publishing.

RTSP reads require a generated password and are restricted to directly connected IPv4 networks. External video transport is encrypted. Your recorder must support RTSPS over TCP and trust the separate certificate downloaded from connection details. Use the stable hostname shown in the address and never disable certificate verification. Replace any older plain-RTSP address; recorders without RTSPS support cannot use export. Never forward the port to the internet. Only the local publisher can write streams. MediaMTX administration and unrelated protocols are disabled. Starnest's portal retains its existing HTTPS, network, session, and origin checks for clip access.

## Hardware limits and recovery

The H3/512 MB target is small. Recording uses a separate 48 MiB memory mount, pauses at its buffer guard, staggers new sources, and defers connections when available memory is low. The recorder has its own memory limit; Homebridge's existing CPU and memory configuration is unchanged. Preview encoding is short and clip finalization is serialized.

These guards protect service availability; they do not establish capacity for nine simultaneous continuous camera recordings. Start with the cameras that matter most. An external recorder is better suited to a larger continuous archive.

Recordings, credentials, metadata, and sessions remain in protected appliance state directories and are excluded from source and release bundles. Preserve those directories during updates. The hub’s [encrypted backup](installation.md#back-up-and-move-to-a-new-hub) does not include recordings. Nothing is uploaded to a cloud service.

If clip assembly fails, the recorder retries up to twice using the saved fragments. If the hub restarts while a clip is being recorded, the recorder finishes that clip from the saved fragments when it starts again. Fragments that still can’t be assembled stay in `.pending` on the recording volume, count toward the storage limit and are removed after 7 days. Footage still in the memory buffer can be lost during shutdown.

If the next segment would exceed a storage limit, the recorder keeps the segments it has already saved. It assembles the shorter clip when there is enough temporary space above the free-space reserve. The original video remains playable once saved. The recorder skips thumbnails and previews for these shortened clips to limit disk use.
