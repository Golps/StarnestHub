#!/usr/bin/env python3
"""Apply Starnest's reviewed edits to the pinned Nest Accfactory plugin.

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
RUNTIME = Path(__file__).resolve().parents[1] / "runtime"
MODULES = {
    "camera": ("dist/plugins/camera.js", "7ce62123a6229a694ed573f3530832cde4c3659a29f00c067e137bc4890bac8d"),
    "floodlight": ("dist/plugins/floodlight.js", "c001853b07190124dad2fd273db64892055339b68590e9da7a3af6b00231432d"),
    "system": ("dist/system.js", "90e5c31a0daed2275104b670789c619c1aa174aedeaf59ec3cfa78bc3f3dac3a"),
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


def edit(source, edits):
    for before, after in edits:
        if source.count(before) != 1:
            raise ValueError("The pinned plugin source changed")
        source = source.replace(before, after)
    return source


def versions(name, original):
    """Every state Starnest can leave a module in: untouched, controls, performance, media."""
    states = [original]
    for layer in (CONTROLS, PERFORMANCE, MEDIA):
        if name in layer:
            states.append(edit(states[-1], layer[name]))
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
    if json.loads((root / "package.json").read_text()).get("version") != VERSION:
        raise ValueError("The plugin version changed")
    originals, modules = [], []
    for name, (relative, digest) in MODULES.items():
        path, saved = root / relative, backup / f"{name}.js"
        current = path.read_bytes()
        original = current if hashlib.sha256(current).hexdigest() == digest else saved.read_bytes()
        if hashlib.sha256(original).hexdigest() != digest:
            raise ValueError("The saved plugin source changed")
        states = [text.encode() for text in versions(name, original.decode())]
        if current not in states:
            raise ValueError(f"{relative} has unknown changes")
        wanted = states[-1]
        if name in MEDIA and not media and current != wanted:
            wanted = states[-2]
        originals.append((saved, original))
        modules.append((path, wanted))
    # Helpers go before the modules that import them.
    names = {"camera-performance.mjs": "starnest-performance.mjs"}
    if media:
        names.update({"camera-media.mjs": "starnest-camera-media.mjs", "media-common.mjs": "starnest-media-common.mjs"})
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
        replace(path, data)
    print("Camera patches applied" + (" with recording." if args.media else "."))


if __name__ == "__main__":
    main()
