#!/usr/bin/env python3
"""Apply Starnest's reviewed edits to supported Nest Accfactory builds.

Every result is computed from the verified original source. A module that holds
neither that source nor an earlier Starnest result stops the script before it
changes anything.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import tempfile

VERSION = "0.4.4"
BETA_VERSION = "1.0.0-beta.27"
RUNTIME = Path(__file__).resolve().parents[1] / "runtime"
MODULES = {
    "camera": ("dist/plugins/camera.js", "7ce62123a6229a694ed573f3530832cde4c3659a29f00c067e137bc4890bac8d"),
    "floodlight": ("dist/plugins/floodlight.js", "c001853b07190124dad2fd273db64892055339b68590e9da7a3af6b00231432d"),
    "system": ("dist/system.js", "90e5c31a0daed2275104b670789c619c1aa174aedeaf59ec3cfa78bc3f3dac3a"),
    "streamer": ("dist/plugins/camera/streamer.js", "be1e6de71f701e34cf90dc25833431c916e2db34fb2089e2f64305712a29ff75"),
    "webrtc": ("dist/plugins/camera/webrtc.js", "0c9e89024652c7ed91680b2014d2ba46bd49dd1d2fd4a12440fb31f72e2878bc"),
}
BETA_MODULES = {
    "camera": ("dist/plugins/camera.js", "c588b82af21c24873b089dd11e8ad6774659f13f3d1f77ed34e110a73e27415f"),
    "floodlight": ("dist/plugins/floodlight.js", "2d7baa35df075059e9525e5c7b644dc9e5628270a1755055ddb927cb4d32112f"),
    "system": ("dist/system.js", "7efd8ebc44a109fc5461cfeab53c173b73a3d6a7a3a31d60e5992bfad2d54736"),
    "streamer": ("dist/camera/streamer.js", "9f9e1197e030dfbd4d94b03f6568f5e2b19bc4a7b4b92b00b6e8177fbc15c12a"),
}
STRICT = "'use strict';"

# Extra motion and light controls stay hidden unless the owner selects them for a device.
MOTION_SERVICE = "    this.motionService = this.addService(this.hap.Service.MotionSensor, '', 1, {});"
EXCLUDED_DEVICE = "            if (trackedDevice === undefined && isFull === true && deviceData?.excluded === true) {"
CONTROLS = {
    "camera": [(MOTION_SERVICE, MOTION_SERVICE + """
    // Starnest: retain motion events for HKSV without a separate motion control.
    this.motionService.setHiddenService(this.deviceData?.starnestExposeMotion !== true);""")],
    "floodlight": [
        ("  onAdd() {\n    if (this.deviceData?.has_light === true) {", """  onAdd() {
    // Starnest: expose the camera itself; extra light controls are opt-in.
    const exposeLight = this.deviceData?.has_light === true && this.deviceData?.starnestExposeLight === true;
    if (exposeLight) {"""),
        ("    if (this.deviceData?.has_light !== true) {", "    if (!exposeLight) {"),
    ],
    "system": [(EXCLUDED_DEVICE, """            // Starnest: per-device optional HomeKit controls; defaults stay minimal.
            const starnestOptions = this.config?.devices?.find((entry) =>
              typeof entry?.serialNumber === 'string' && entry.serialNumber.toUpperCase() === serialNumber.toUpperCase());
            deviceData.starnestExposeMotion = starnestOptions?.starnestExposeMotion === true;
            deviceData.starnestExposeLight = starnestOptions?.starnestExposeLight === true;

""" + EXCLUDED_DEVICE)],
}

# Shared, cancellable snapshots and a faster start of live video. HKSV recording
# keeps its own input inspection and encoding.
WALLCLOCK = "...(this.deviceData?.ffmpeg?.transcode === true ? [] : ['-use_wallclock_as_timestamps', '1']),"
SNAPSHOT = ("let response = await this.get({ uuid: this.deviceData.nest_google_device_uuid, "
            "camera_snapshot: Buffer.alloc(0) });")
SEND_COMMAND = "connection.grpcTransport.command('nestlabs.gateway.v1.', 'ResourceApi', 'SendCommand', {"
UPLOAD_IMAGE = """type_url: 'type.nestlabs.com/nest.trait.product.camera.UploadLiveImageTrait.UploadLiveImageRequest',
                value: {},
              },
            },
          ],
        })"""
PERFORMANCE = {
    "camera": [
        (STRICT, STRICT + "\n// Starnest camera performance v1"),
        (WALLCLOCK, WALLCLOCK + """
        // Raw H264 has known framing; bound startup inspection instead of FFmpeg's 5s default.
        '-probesize', '131072', '-analyzeduration', '1000000',"""),
        # An unexpected upstream exception must still complete HomeKit's callback.
        (SNAPSHOT, f"""let response;
      try {{ {SNAPSHOT.removeprefix("let ")} }}
      catch {{ return callback(new Error('Unable to obtain Camera/Doorbell snapshot')); }}"""),
    ],
    "system": [
        (STRICT, STRICT + """
// Starnest camera performance v1
import { SnapshotRequests, abortable, waitForSnapshot } from './starnest-performance.mjs';"""),
        ("const SNAPSHOT_TIMEOUT = 7000;", "const starnestSnapshots = new SnapshotRequests();"),
        ("""await Promise.race([
            this.#getCameraSnapshot(uuid, nest_google_device_uuid),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Snapshot request timeout')), SNAPSHOT_TIMEOUT)),
          ])""", "await starnestSnapshots.get(uuid + ':' + nest_google_device_uuid, "
                 "(signal) => this.#getCameraSnapshot(uuid, nest_google_device_uuid, signal))"),
        ("async #getCameraSnapshot(uuid, nest_google_device_uuid) {",
         "async #getCameraSnapshot(uuid, nest_google_device_uuid, signal) {"),
        ("timeout: SNAPSHOT_FETCH_TIMEOUT,", "timeout: SNAPSHOT_FETCH_TIMEOUT,\n          signal,"),
        ("let grpcResult = await " + SEND_COMMAND, "let grpcResult = await abortable(" + SEND_COMMAND),
        (UPLOAD_IMAGE + ";", UPLOAD_IMAGE + ", signal);"),
        ("await Promise.race([waitForSnapshotUpdate, new Promise((resolve) => setTimeout(resolve, SNAPSHOT_WAIT_TIMEOUT))]);",
         "await waitForSnapshot(waitForSnapshotUpdate, signal, SNAPSHOT_WAIT_TIMEOUT);"),
    ],
}

# The optional recording service receives camera events and video from the same connection.
CAMERA_TIMER = "    this.addTimer(TIMERS.CAMERA_EVENTS.name, { interval: TIMERS.CAMERA_EVENTS.interval });"
CAMERA_EVENTS = "    // Process camera events, the most recent event is first"
MEDIA = {
    "camera": [
        (STRICT, STRICT + "\n// Starnest media v1\nimport { CameraMedia } from '../starnest-camera-media.mjs';"),
        (CAMERA_TIMER, CAMERA_TIMER + "\n    this.starnestMedia ??= new CameraMedia(this);"),
        ("  async onRemove() {", """  async onRemove() {
    await this.starnestMedia?.stop();
    this.starnestMedia = undefined;"""),
        ("  async onShutdown() {", "  async onShutdown() {\n    await this.starnestMedia?.stop();"),
        (CAMERA_EVENTS, "    void this.starnestMedia?.events(deviceData.events);\n\n" + CAMERA_EVENTS),
    ],
}

# Keep the original edits above byte-for-byte replayable. Beta keeps history on
# the motion service and resolves overrides by serial across both account APIs.
BETA_MOTION_SERVICE = "    this.motionService = this.addService(this.hap.Service.MotionSensor, '', 1, { history: {} });"
BETA_CAMERA_DEVICE = ("        if ([DEVICE_TYPE.CAMERA, DEVICE_TYPE.DOORBELL, DEVICE_TYPE.FLOODLIGHT]"
                      ".includes(deviceModule.class.TYPE) === true) {")
BETA_CONTROLS = {
    "camera": [(BETA_MOTION_SERVICE, BETA_MOTION_SERVICE + """
    // Starnest: hide only the tile. Keep the controller's motion sensor active.
    this.motionService.setHiddenService(this.deviceData?.starnestExposeMotion !== true);""")],
    "floodlight": CONTROLS["floodlight"],
    "system": [
        ("import { processConfig } from './config.js';", "import { processConfig, resolveDeviceOptions } from './config.js';"),
        (BETA_CAMERA_DEVICE, BETA_CAMERA_DEVICE + """
          const { deviceOptions } = resolveDeviceOptions(this.config, { serialNumber });
          deviceData.starnestExposeMotion = deviceOptions?.starnestExposeMotion === true;
          deviceData.starnestExposeLight = deviceOptions?.starnestExposeLight === true;"""),
    ],
}

# Beta shares and cancels snapshot reads natively. Its RTP input no longer
# uses the raw H.264 live probe. Leave those paths and both HKSV delegates intact.
BETA_PERFORMANCE = {}
BETA_MEDIA = {
    "camera": [
        (STRICT, STRICT + "\n// Starnest media\nimport { CameraMedia } from '../starnest-camera-media.mjs';"),
        (CAMERA_TIMER, CAMERA_TIMER + "\n    this.starnestMedia ??= new CameraMedia(this);"),
        ("      this.#updateMotion(deviceData);", """      void this.starnestMedia?.events(deviceData.events);
      this.#updateMotion(deviceData);"""),
        # Beta's onRemove calls onShutdown. Retire all owners before waiting on any of them.
        ("    let stopping = this.streamer?.stopEverything?.();", """    const stoppingMedia = this.starnestMedia?.stop();
    this.starnestMedia = undefined;
    let stopping = this.streamer?.stopEverything?.();"""),
        ("    await stopping;", "    await Promise.all([stopping, stoppingMedia]);"),
    ],
}


# 0.4.4 registers every replacement Streamer for the lifetime of the camera UUID.
# As in beta.27, route commands through the camera's current owner. NestCamera
# already forwards updates to that owner and Streamer has no timer hook.
ON_MESSAGE = "  async onMessage(type, message) {"
ROUTING = {
    "camera": [(ON_MESSAGE, ON_MESSAGE + """
    if (Object.values(Streamer.MESSAGE_TYPE).includes(type)) {
      return this.streamer?.onMessage(type, message);
    }
""")],
    "streamer": [("""    HomeKitDevice.message(uuid, Streamer.MESSAGE, this);
    HomeKitDevice.message(uuid, HomeKitDevice.UPDATE, this);
    HomeKitDevice.message(uuid, HomeKitDevice.TIMER, this);""",
                  "    // NestCamera forwards messages to its current streamer.")],
}


# An active 0.4.4 pipe keeps its original includeAudio setting. Silence muted
# packets before retention and protect already queued audio at playout.
AUDIO_PRIVACY = [
    ('  #itemIndex = 0;', """  #starnestAudioStart = 0; // Do not replay audio retained before a mute, even after re-enabling.
  #itemIndex = 0;"""),
    ('      this.audioEnabled = deviceData.audio_enabled === true;', """      if (this.audioEnabled !== (deviceData.audio_enabled === true)) {
        this.#starnestAudioStart = this.#itemIndex;
        // Reject delayed audio from the old source position on re-enable.
        this.#lastMediaTime.audioFloor = Infinity;
        this.#lastMediaTime.audioChanged = Date.now();
      }
      this.audioEnabled = deviceData.audio_enabled === true;"""),
    ('  addMedia(media) {', """  #starnestSilence(codec, data) {
    // Preserve FFmpeg input timing for each muted frame, using the transport's own fallback for mono AAC.
    if (codec === StreamTransport.CODEC_TYPE.PCM) return Buffer.alloc(data.length);
    const audio = this.#transport?.audio;
    if (codec === StreamTransport.CODEC_TYPE.AAC && audio?.codec === codec &&
        audio.sampleRate === 48000 && audio.channels === 1 && Buffer.isBuffer(audio.blank)) return audio.blank;
  }

  addMedia(media) {"""),
    ('    // Ensure monotonic media time.', """    // Compare source timestamps before the playout scheduler adjusts them.
    // Either track can lead. A source reset clears these limits with its clocks.
    // A camera may pause its audio clock while muted, so stop comparing after five seconds.
    const clock = this.#lastMediaTime;
    if (mediaType === Streamer.MEDIA_TYPE.VIDEO) {
      clock.latestVideo = Math.max(sourceTimestamp, clock.latestVideo ?? -Infinity);
      if (this.audioEnabled && clock.audioFloor === Infinity)
        clock.audioFloor = Math.max(clock.latestVideo, (clock.latestAudio ?? -Infinity) + 1);
    }
    if (mediaType === Streamer.MEDIA_TYPE.AUDIO) {
      clock.latestAudio = Math.max(sourceTimestamp, clock.latestAudio ?? -Infinity);
      if (!this.audioEnabled ||
          (sourceTimestamp < (clock.audioFloor ?? -Infinity) && now - clock.audioChanged < 5000)) {
        data = this.#starnestSilence(codec, data);
        if (!data) return;
      }
    }

    // Ensure monotonic media time."""),
    ('    this.#itemIndex = 0;', """    this.#itemIndex = 0;
    this.#starnestAudioStart = 0;"""),
    ("""        writeAccepted = outputAudio.write(item.data) !== false;
        this.#statsWrite(output, Streamer.MEDIA_TYPE.AUDIO, dateNow);""", """        const audio = item.index < this.#starnestAudioStart
          ? this.#starnestSilence(item.codec, item.data) : item.data;
        if (audio) {
          writeAccepted = outputAudio.write(audio) !== false;
          this.#statsWrite(output, Streamer.MEDIA_TYPE.AUDIO, dateNow);
        }"""),
]


# A viewer or local publisher can keep a camera's timeline alive while HKSV
# is off. Record the next index on each transition into buffering. A new
# recording may seek later, but never earlier, even if audio leads video.
RECORDING_WINDOW = {
    VERSION: [
        ("  #bufferEnabled = false;", "  #starnestRecordStart = 0;\n  #bufferEnabled = false;"),
        ("    this.#bufferEnabled = true;", """    if (this.#bufferEnabled !== true) this.#starnestRecordStart = this.#itemIndex;
    this.#bufferEnabled = true;"""),
        ("      // Never allow cursor to point before current retained window.", """      startCursor = Math.max(startCursor, this.#bufferEnabled ? this.#starnestRecordStart : this.#itemIndex);
      // Never allow cursor to point before current retained window."""),
    ],
    BETA_VERSION: [
        ("  #bufferEnabled = false;", "  #starnestRecordStart;\n  #bufferEnabled = false;"),
        ("      this.#bufferEnabled = true;", """      if (this.#bufferEnabled !== true) {
        this.#starnestRecordStart = { video: this.#timeline.end('video'), audio: this.#timeline.end('audio') };
      }
      this.#bufferEnabled = true;"""),
        ("      for (let index = timeline.start('video'); index < timeline.end('video'); index++) {",
         """      let floor = this.#bufferEnabled ? this.#starnestRecordStart.video : timeline.end('video');
      for (let index = Math.max(floor, timeline.start('video')); index < timeline.end('video'); index++) {"""),
        ("    output.prebufferEnd = prebuffer", """    if (prebuffer && this.#bufferEnabled) {
      output.audioCursor = Math.max(output.audioCursor, this.#starnestRecordStart.audio);
    }
    output.prebufferEnd = prebuffer"""),
    ],
}


# 0.4.4 decodes every camera's sound on arrival, even when nothing plays or records it.
# Keep the Opus packets and decode them for each output instead. Beta.27 already
# leaves its sound encoded.
ON_DEMAND_AUDIO = {
    "webrtc": [
        ("import { Decoder } from '@evan/opus';", "import { retainOpus } from '../../starnest-camera-audio.mjs';"),
        ("  #opusDecoder = new Decoder({ channels: 2, sample_rate: 48000 });\n", ""),
        ("decoded = this.#opusDecoder.decode(payload);", "decoded = retainOpus(payload);"),
    ],
    "streamer": [
        (STRICT, STRICT + "\nimport { pcmFor, silence } from '../../starnest-camera-audio.mjs';"),
        ("if (codec === StreamTransport.CODEC_TYPE.PCM) return Buffer.alloc(data.length);",
         "if (codec === StreamTransport.CODEC_TYPE.PCM) return silence(data);"),
        ("          writeAccepted = outputAudio.write(audio) !== false;",
         "          writeAccepted = outputAudio.write(pcmFor(output, audio)) !== false;"),
    ],
}


def policy(version):
    if version == VERSION:
        return MODULES, (CONTROLS, PERFORMANCE, MEDIA)
    if version == BETA_VERSION:
        return BETA_MODULES, (BETA_CONTROLS, BETA_PERFORMANCE, BETA_MEDIA)
    raise ValueError("The plugin version changed")


def originals_dir(backup, version):
    """Preserve the original flat 0.4.4 backup across upgrades and downgrades."""
    policy(version)
    return backup if version == VERSION else backup / version


def edit(source, edits):
    for before, after in edits:
        if source.count(before) != 1:
            raise ValueError("The pinned plugin source changed")
        source = source.replace(before, after)
    return source


def versions(name, original, version=VERSION):
    """Keep historical states in order, then append the current install targets."""
    states = [original]
    _, layers = policy(version)
    for layer in layers:
        if name in layer:
            states.append(edit(states[-1], layer[name]))
    if version == VERSION and name in ROUTING:
        # Both controls-only and media installations can upgrade in place.
        targets = states[-2:] if name in MEDIA else states[-1:]
        states.extend(edit(source, ROUTING[name]) for source in targets)
    if version == VERSION and name == "streamer":
        states.append(edit(states[-1], AUDIO_PRIVACY))
    if name == "streamer":
        states.append(edit(states[-1], RECORDING_WINDOW[version]))
    if version == VERSION and name in ON_DEMAND_AUDIO:
        states.append(edit(states[-1], ON_DEMAND_AUDIO[name]))
    return states


def replace(path, data):
    """Write a file so that a power cut leaves either the old or the new one."""
    if path.exists() and path.read_bytes() == data:
        return
    fd, temp = tempfile.mkstemp(dir=path.parent, prefix=".starnest-")
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.chmod(temp, 0o644)
        os.replace(temp, path)
    finally:
        Path(temp).unlink(missing_ok=True)


def plan(root, backup, media):
    """Return every file to write, or raise before anything has changed."""
    package = json.loads((root / "package.json").read_text())
    if not isinstance(package, dict) or package.get("name") != "homebridge-nest-accfactory":
        raise ValueError("Unexpected plugin identity")
    version = package.get("version")
    sources, (_, performance, media_edits) = policy(version)
    saved_dir = originals_dir(backup, version)
    originals, modules = [], []
    for name, (relative, digest) in sources.items():
        path, saved = root / relative, saved_dir / f"{name}.js"
        current = path.read_bytes()
        have_backup = saved.exists()
        original = saved.read_bytes() if have_backup else current
        if hashlib.sha256(original).hexdigest() != digest:
            raise ValueError("The saved plugin source changed" if have_backup else f"{relative} has unknown changes")
        states = [text.encode() for text in versions(name, original.decode(), version)]
        if current not in states:
            raise ValueError(f"{relative} has unknown changes")
        wanted = states[-1]
        if name in media_edits:
            # An ordinary rerun must preserve the attached service and repair its helpers.
            media = media or current == wanted or (version == VERSION and name in ROUTING and current == states[-3])
            if not media:
                wanted = states[-2]
        originals.append((saved, original))
        modules.append((path, wanted))
    # Helpers go before the modules that import them.
    names = {"camera-performance.mjs": "starnest-performance.mjs"} if performance else {}
    if media:
        names.update({"camera-media.mjs": "starnest-camera-media.mjs", "media-common.mjs": "starnest-media-common.mjs"})
    if version == VERSION:
        names["camera-audio.mjs"] = "starnest-camera-audio.mjs"
    helpers = [(root / "dist" / target, (RUNTIME / source).read_bytes()) for source, target in names.items()]
    return originals + helpers + modules


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default="/var/lib/homebridge/node_modules/homebridge-nest-accfactory")
    parser.add_argument("--backup", type=Path, default="/var/lib/homebridge/.starnest-plugin-originals")
    parser.add_argument("--media", action="store_true", help="also connect the optional recording service")
    args = parser.parse_args()
    try:
        files = plan(args.root, args.backup, args.media)
    except (OSError, ValueError) as error:
        raise SystemExit(f"Nothing was changed. Review the camera patches: {error}.")
    args.backup.mkdir(parents=True, exist_ok=True, mode=0o700)
    for path, data in files:
        # A second reviewed version gets its own private originals directory.
        if path.parent == args.backup / BETA_VERSION:
            path.parent.mkdir(mode=0o700, exist_ok=True)
        replace(path, data)
    print("Camera patches applied" + (" with recording." if args.media else "."))


if __name__ == "__main__":
    main()
