#!/usr/bin/env python3
"""Update this hub to a newer signed Starnest release, or put the previous one back."""
import argparse
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request

REPOSITORY = "Golps/StarnestHub"
FILES = ("starnest.tar.gz", "starnest.sha256", "starnest.sig")
LIMIT = 64 * 1024 * 1024
NEEDED_SPACE = 1024 * 1024 * 1024

APP = Path("/opt/starnest")
KEY = Path("/etc/starnest/release-signing.pub")
CERT = Path("/etc/starnest/tls/cert.pem")
PORTAL_ENV = Path("/etc/starnest/portal.env")
PORTAL_STATE = Path("/var/lib/starnest-portal")
BRIDGE = Path("/var/lib/homebridge")
UNITS = Path("/etc/systemd/system")
MAINTENANCE = Path("/var/lib/starnest-maintenance")
JOURNAL = MAINTENANCE / "update.json"
RECOVERY = UNITS / "starnest-update-recovery.service"
STATUS = Path("/run/starnest-update/status.json")
LOCK = Path("/run/lock/starnest-install.lock")
SERVICES = ("homebridge", "starnest-portal", "avahi-daemon", "starnest-connectivity.timer")

# Present only while an update is running, so a power cut cannot strand the hub
# between two versions. It runs a copy that the update itself does not replace.
RECOVERY_UNIT = f"""[Unit]
Description=Return to the previous Starnest version after an interrupted update
ConditionPathExists={JOURNAL}

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I -B {MAINTENANCE}/update.py --recover
RuntimeDirectory=starnest-update
RuntimeDirectoryPreserve=yes
TimeoutStartSec=30min

[Install]
WantedBy=multi-user.target
"""


class Stopped(Exception):
    """An expected reason to stop, worded for the owner."""


def run(*args, **kwargs):
    return subprocess.run([str(a) for a in args], check=True, **kwargs)


def report(state, message, version=None):
    """Tell the terminal, and the portal when it asked for this update."""
    print(message, flush=True)
    if os.geteuid() == 0 and STATUS.parent.is_dir():
        temp = STATUS.with_suffix(".tmp")
        temp.write_text(json.dumps({"state": state, "message": message, "version": version, "time": time.time()}))
        temp.chmod(0o644)
        temp.replace(STATUS)


def number(version):
    if not re.fullmatch(r"\d{1,4}\.\d{1,4}\.\d{1,4}", str(version)):
        raise Stopped("The release has an unexpected version number.")
    return tuple(int(part) for part in version.split("."))


def installed_version():
    return json.loads((APP / "release.json").read_text())["version"]


def latest_version():
    request = urllib.request.Request(f"https://api.github.com/repos/{REPOSITORY}/releases/latest",
                                     headers={"User-Agent": "Starnest", "Accept": "application/vnd.github+json"})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            version = json.loads(response.read(1024 * 1024))["tag_name"]
    except (OSError, ValueError, KeyError) as error:
        raise Stopped("Could not check for a new release. Check the hub's internet connection.") from error
    number(version)
    return version


def download(version, folder):
    for name in FILES:
        run("curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
            "--proto-redir", "=https", "--retry", "3", "--max-time", "300", "--max-filesize", LIMIT,
            "--output", folder / name, f"https://github.com/{REPOSITORY}/releases/download/{version}/{name}")


def verify(folder):
    """Check the bundle against the key this hub already trusts, never a downloaded one."""
    bundle = folder / FILES[0]
    if bundle.stat().st_size > LIMIT:
        raise Stopped("The release is larger than permitted.")
    if (folder / FILES[1]).read_text().split() != [hashlib.sha256(bundle.read_bytes()).hexdigest(), bundle.name]:
        raise Stopped("The release does not match its checksum.")
    try:
        signature = base64.b64decode((folder / FILES[2]).read_bytes().strip(), validate=True)
    except ValueError as error:
        raise Stopped("The release signature is damaged.") from error
    with tempfile.NamedTemporaryFile() as raw:
        raw.write(signature)
        raw.flush()
        result = subprocess.run(["openssl", "pkeyutl", "-verify", "-pubin", "-inkey", str(KEY), "-rawin",
                                 "-in", str(bundle), "-sigfile", raw.name], capture_output=True)
    if len(signature) != 64 or result.returncode:
        raise Stopped("The release is not signed with the key this hub trusts. Nothing was changed.")
    return bundle


def unpack(bundle, target):
    """Write exactly the files named by the signed manifest."""
    with tarfile.open(bundle, "r:gz") as archive:
        contents = {}
        for item in archive:
            path = PurePosixPath(item.name)
            if not item.isfile() or path.is_absolute() or ".." in path.parts or item.name in contents:
                raise Stopped("The release contains an unexpected file.")
            contents[item.name] = (archive.extractfile(item).read(), 0o755 if item.mode & 0o100 else 0o644)
    manifest = json.loads(contents.get("release.json", (b"{}",))[0])
    listed = manifest.get("files", {})
    if {name: hashlib.sha256(data).hexdigest() for name, (data, _) in contents.items() if name != "release.json"} != listed:
        raise Stopped("The release does not match its file list.")
    target.mkdir(mode=0o755)
    for name, (data, mode) in contents.items():
        path = target / name
        path.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
        path.write_bytes(data)
        path.chmod(mode)
    number(manifest["version"])
    return manifest["version"]


def begin(entry):
    shutil.copyfile(Path(__file__).resolve(), MAINTENANCE / "update.py")
    RECOVERY.write_text(RECOVERY_UNIT)
    run("systemctl", "daemon-reload")
    run("systemctl", "enable", "--quiet", RECOVERY.name)
    temp = JOURNAL.with_suffix(".tmp")
    temp.write_text(json.dumps(entry))
    os.sync()
    temp.replace(JOURNAL)
    os.sync()


def finish():
    os.sync()
    JOURNAL.unlink(missing_ok=True)
    if RECOVERY.exists():
        run("systemctl", "disable", "--quiet", RECOVERY.name)
        RECOVERY.unlink()
    (MAINTENANCE / "update.py").unlink(missing_ok=True)


def copy_tree(source, target):
    # Every tool that changes these files replaces them, so links keep the old
    # contents without copying hundreds of megabytes on a memory card.
    if subprocess.run(["cp", "-al", str(source), str(target)], capture_output=True).returncode:
        shutil.rmtree(target, ignore_errors=True)
        run("cp", "-a", source, target)


def snapshot(folder):
    folder.mkdir(mode=0o700)
    bridge = folder / "bridge"
    bridge.mkdir()
    for name in ("config.json", "auth.json", "package.json", "package-lock.json", "persist", "accessories"):
        if (BRIDGE / name).exists():
            run("cp", "-a", BRIDGE / name, bridge / name)
    copy_tree(BRIDGE / "node_modules", bridge / "node_modules")
    run("cp", "-a", PORTAL_STATE, folder / "portal")
    units = folder / "units"
    units.mkdir()
    for unit in UNITS.glob("starnest-*"):
        run("cp", "-a", unit, units / unit.name)


def restore(entry):
    """Put the previous application, plugins and units back without the network."""
    folder = Path(entry["snapshot"])
    previous = folder / "app"
    if previous.is_dir():
        if APP.exists():
            shutil.rmtree(APP)
        previous.rename(APP)
    units = folder / "units"
    if units.is_dir():
        run("systemctl", "stop", "homebridge")
        # Pairing and account files are not touched: installers only add to them.
        for name in ("package.json", "package-lock.json"):
            if (folder / "bridge" / name).exists():
                run("cp", "-a", folder / "bridge" / name, BRIDGE / name)
        saved = folder / "bridge/node_modules"
        if saved.is_dir():
            shutil.rmtree(BRIDGE / "node_modules", ignore_errors=True)
            saved.rename(BRIDGE / "node_modules")
        for unit in UNITS.glob("starnest-*"):
            if unit != RECOVERY and unit.is_file() and not (units / unit.name).exists():
                run("systemctl", "disable", "--now", unit.name)
                unit.unlink()
        for unit in units.iterdir():
            run("cp", "-a", "-T", unit, UNITS / unit.name)
        run("systemctl", "daemon-reload")
        run("systemctl", "restart", "homebridge", "starnest-portal")
        if (UNITS / "starnest-media.service").exists():
            run("systemctl", "restart", "starnest-media")
        run("systemctl", "start", "starnest-connectivity.timer")
    finish()


def setup_address():
    for line in PORTAL_ENV.read_text().splitlines():
        if line.startswith("STARNEST_SETUP_IP="):
            return line.split("=", 1)[1].strip()
    raise Stopped("The portal configuration has no setup address. Run install-portal.sh first.")


def install(lock):
    scripts = APP / "scripts"
    steps = [("install-runtime.sh",), ("install-portal.sh", setup_address()), ("install-video-security.sh",)]
    if (UNITS / "starnest-media.service").exists():
        steps.append(("install-media.sh",))
    for name, *args in steps:
        run("bash", scripts / name, *args, pass_fds=(lock.fileno(),), stdin=subprocess.DEVNULL)


def ready():
    for unit in SERVICES:
        run("systemctl", "is-active", "--quiet", unit)
    for _ in range(60):
        result = subprocess.run(["curl", "--fail", "--silent", "--noproxy", "*", "--max-time", "3",
                                 "--cacert", str(CERT), "--resolve", "starnest.local:443:127.0.0.1",
                                 "https://starnest.local/api/bootstrap"], capture_output=True)
        try:
            if result.returncode == 0 and isinstance(json.loads(result.stdout)["setup"], bool):
                return
        except (ValueError, KeyError, TypeError):
            pass
        time.sleep(2)
    raise Stopped("The portal did not answer after the update.")


def recover():
    if JOURNAL.exists():
        entry = json.loads(JOURNAL.read_text())
        report("working", f"The update was interrupted. Putting Starnest {entry['from']} back.")
        restore(entry)
        report("failed", f"The update to {entry['to']} was interrupted. Starnest {entry['from']} is running again.", entry["from"])


def update(source, lock):
    MAINTENANCE.mkdir(mode=0o700, parents=True, exist_ok=True)
    recover()
    current = installed_version()
    with tempfile.TemporaryDirectory(dir=APP.parent, prefix=".starnest-") as temp:
        folder = Path(temp)
        if source:
            for name in FILES:
                shutil.copyfile(source / name, folder / name)
        else:
            wanted = latest_version()
            if number(wanted) <= number(current):
                report("current", f"Starnest {current} is the latest release.", current)
                return
            report("working", f"Downloading Starnest {wanted}.", wanted)
            download(wanted, folder)
        version = unpack(verify(folder), folder / "app")
        if not source and version != wanted:
            raise Stopped("The download is a different version than the one announced.")
        if number(version) <= number(current):
            raise Stopped(f"Starnest {current} is installed. This release is {version}, which is not newer.")
        run(sys.executable, "-IB", folder / "app/scripts/check-platform.py", stdout=subprocess.DEVNULL)
        if shutil.disk_usage(APP.parent).free < NEEDED_SPACE:
            raise Stopped("Free at least 1 GB on the hub before updating.")
        report("working", f"Installing Starnest {version}. Apple Home may be unavailable for a few minutes.", version)
        for old in MAINTENANCE.glob("before-update-*"):
            shutil.rmtree(old)
        kept = MAINTENANCE / f"before-update-{version}"
        snapshot(kept)
        # From here an interruption or failure returns to this snapshot.
        entry = {"from": current, "to": version, "snapshot": str(kept)}
        begin(entry)
        try:
            run("systemctl", "stop", "starnest-connectivity.timer")
            copy_tree(APP, kept / "app.partial")
            (kept / "app.partial").rename(kept / "app")
            shutil.rmtree(APP)
            (folder / "app").rename(APP)
            install(lock)
            ready()
        except (OSError, ValueError, Stopped, subprocess.CalledProcessError) as error:
            print(error, file=sys.stderr)
            report("working", "The update failed. Putting the previous version back.", version)
            restore(entry)
            raise Stopped(f"Starnest {version} could not be installed. Starnest {current} is running again.") from error
        finish()
        report("done", f"Starnest {version} is installed. The previous version is kept in {kept}.", version)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="only say whether a newer release exists")
    parser.add_argument("--from", dest="source", type=Path, metavar="DIR",
                        help="use the three release files in this folder instead of downloading them")
    parser.add_argument("--recover", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.check:
        current, latest = installed_version(), latest_version()
        newer = number(latest) > number(current)
        print(f"Starnest {latest} is available. This hub has {current}." if newer else f"Starnest {current} is the latest release.")
        return
    if os.geteuid() != 0:
        raise Stopped("Run this with sudo on the hub.")
    os.environ["PATH"] = "/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin"
    os.umask(0o022)
    with LOCK.open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise Stopped("Another Starnest installation is running.") from error
        if args.recover:
            recover()
        else:
            update(args.source, lock)


if __name__ == "__main__":
    try:
        main()
    except Stopped as stop:
        report("failed", str(stop))
        raise SystemExit(1)
    except (OSError, ValueError, KeyError, tarfile.TarError, subprocess.CalledProcessError) as problem:
        report("failed", f"The update stopped: {problem}")
        raise SystemExit(1)
