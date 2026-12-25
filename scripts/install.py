#!/usr/bin/env python3
"""Install a downloaded Starnest release on a fresh Debian-family system."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
import time


APP = Path("/opt/starnest")
CONFIG = Path("/etc/starnest")
STATE = Path("/var/lib/starnest-installer")
RECEIPT = STATE / "install.json"
CERT = CONFIG / "tls/cert.pem"
PUBLIC_CERT = Path("/usr/local/share/starnest/portal.crt")


def abort(message):
    raise SystemExit(message)


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def verify(folder):
    bundle = folder / "starnest.tar.gz"
    digest = hashlib.sha256(bundle.read_bytes()).hexdigest()
    if (folder / "starnest.sha256").read_text().split() != [digest, bundle.name]:
        abort("The download is damaged. Run the installer again.")
    return digest


def checkpoint(phase, digest):
    temp = RECEIPT.with_suffix(".tmp")
    temp.write_text(json.dumps({"digest": digest, "phase": phase}) + "\n")
    temp.replace(RECEIPT)


def current_install(digest):
    if RECEIPT.is_file():
        state = json.loads(RECEIPT.read_text())
        if state["phase"] != "complete" and state.get("digest") != digest:
            # A newer release came out before this installation finished. Every step
            # can run again, so replace the files and start over with the new one.
            if APP.exists():
                shutil.rmtree(APP)
            checkpoint("new", digest)
            state = json.loads(RECEIPT.read_text())
        return state
    existing = [APP, CONFIG, Path("/var/lib/homebridge"), *Path("/var/lib").glob("starnest-*"),
                *Path("/etc/systemd/system").glob("starnest-*")]
    status = subprocess.run(["dpkg-query", "-W", "-f=${db:Status-Status}", "homebridge"],
                            capture_output=True, text=True)
    unit = subprocess.run(
        ["systemctl", "show", "homebridge.service", "--property=LoadState", "--value"],
        capture_output=True, text=True)
    if unit.stdout.strip() != "not-found":
        abort("Homebridge service exists or systemd is unavailable. Check the system before installing.")
    if shutil.which("homebridge") or status.stdout == "installed" or any(p != STATE and (p.exists() or p.is_symlink()) for p in existing):
        abort("Existing Homebridge or Starnest installation found. Use the update guide.")
    return None


def ready():
    for unit in ("homebridge", "starnest-portal", "avahi-daemon", "starnest-connectivity.timer"):
        run("systemctl", "is-active", "--quiet", unit)
    for attempt in range(30):
        result = subprocess.run(["curl", "--fail", "--silent", "--noproxy", "*", "--max-time", "3",
                                 "--cacert", str(CERT), "--resolve", "starnest.local:443:127.0.0.1",
                                 "https://starnest.local/api/bootstrap"], capture_output=True)
        if result.returncode == 0:
            try:
                if isinstance(json.loads(result.stdout).get("setup"), bool):
                    break
            except (ValueError, AttributeError):
                pass
        if attempt == 29:
            abort("Portal is not ready. Check the services and rerun the installer.")
        time.sleep(1)
    run("install", "-D", "-m", "0644", CERT, PUBLIC_CERT)
    print("\nStarnest is installed. Open http://starnest.local on a phone or computer at home to set it up.", flush=True)
    print("To check the hub's certificate before you trust it, compare this fingerprint:", flush=True)
    run("openssl", "x509", "-in", PUBLIC_CERT, "-noout", "-fingerprint", "-sha256")


def install(folder):
    with open("/run/lock/starnest-install.lock", "a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            abort("Another Starnest installation is running.")
        digest = verify(folder)
        state = current_install(digest)
        phase = state["phase"] if state else "new"
        if phase == "complete":
            print("Starnest is already installed. To update it, open Settings in the portal.", flush=True)
            ready()
            return
        if phase not in ("new", "files", "runtime", "portal"):
            abort("Unrecognized installation checkpoint.")
        # A power cut leaves the unpacked download behind. Nothing else holds the lock now.
        for old in APP.parent.glob(".starnest-*"):
            shutil.rmtree(old)
        # Extract into a private parent on the destination filesystem for an atomic move.
        with tempfile.TemporaryDirectory(dir=APP.parent, prefix=".starnest-") as staging:
            source = Path(staging) / "app"
            source.mkdir(mode=0o755)
            run("tar", "-xzf", folder / "starnest.tar.gz", "-C", source)
            run(sys.executable, "-IB", source / "scripts/check-platform.py")
            run(sys.executable, "-IB", source / "scripts/check-connectivity.py", "--hub-address", stdout=subprocess.DEVNULL)
            STATE.mkdir(mode=0o700, exist_ok=True)
            if not state:
                checkpoint("new", digest)
            if not APP.exists():
                if phase != "new":
                    abort("Application files are missing. Inspect the installation before continuing.")
                source.rename(APP)
            else:
                # Refuse to resume against altered application code.
                for original in source.rglob("*"):
                    if original.is_file():
                        dest = APP / original.relative_to(source)
                        if dest.resolve() != dest or not dest.is_file() or dest.read_bytes() != original.read_bytes():
                            abort("Installed files differ from the release. Inspect them before continuing.")
        CONFIG.mkdir(mode=0o755, exist_ok=True)
        if phase == "new":
            checkpoint("files", digest)
            phase = "files"
        for before, after, command in [
                ("files", "runtime", "install-runtime.sh"),
                ("runtime", "portal", "install-portal.sh"),
                ("portal", "services", "install-video-security.sh")]:
            if phase == before:
                run("bash", APP / "scripts" / command, pass_fds=(lock.fileno(),))
                phase = after
                if after != "services":
                    checkpoint(after, digest)
        ready()
        checkpoint("complete", digest)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from", dest="source", type=Path, required=True, metavar="DIR",
                        help="folder with starnest.tar.gz and starnest.sha256")
    args = parser.parse_args()
    if platform.system() != "Linux" or not Path("/run/systemd/system").is_dir() or not Path("/etc/debian_version").is_file():
        abort("Run this installer on a fresh Raspberry Pi OS or Debian-family system with systemd.")
    if os.geteuid() != 0:
        os.execvp("sudo", ["sudo", "--", "/usr/bin/python3", "-I", str(Path(__file__).resolve()),
                            "--from", str(args.source.resolve())])
    os.environ["PATH"] = "/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin"
    os.umask(0o022)
    install(args.source.resolve())


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        abort(f"Installation stopped: {error}")
