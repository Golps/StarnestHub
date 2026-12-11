#!/usr/bin/env python3
"""Install the signed Starnest release on a fresh Debian-family system."""
import argparse
import base64
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
import time


VERSION = "0.7.2"
DIGEST = "fced8024542c74d3eaa6c559c4a23416a361344f957743e37a7655b7907c1f33"
# Immutable GitHub snapshot of the signed distribution, independent of the latest release alias.
DOWNLOAD = "https://raw.githubusercontent.com/Golps/StarnestHub/3a2e93a424437b4ee52e0e926c2f67b39dc61fe7/release"
PUBLIC_KEY = b"""-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAJzE1bZh59OOx6aKKMXa3YKlFXlKMdj/C/psC3xWL1g4=
-----END PUBLIC KEY-----
"""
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


def destination_ip(value):
    try:
        ip = ipaddress.IPv4Address(value)
        if not (ip.is_loopback or ip.is_unspecified or ip.is_multicast or int(ip) == 0xffffffff):
            return str(ip)
    except ValueError:
        pass
    abort("Enter the LAN IPv4 address of the computer that will open the portal.")


def verify(folder):
    bundle = folder / "starnest.tar.gz"
    if (folder / "starnest.sha256").read_text().split() != [DIGEST, bundle.name]:
        abort("Unexpected release checksum or filename.")
    if hashlib.sha256(bundle.read_bytes()).hexdigest() != DIGEST:
        abort("Bundle checksum mismatch.")
    key = folder / "release-signing.pub"
    key.write_bytes(PUBLIC_KEY)
    signature = base64.b64decode((folder / "starnest.sig").read_bytes().strip(), validate=True)
    if len(signature) != 64:
        abort("Invalid Ed25519 signature length.")
    raw = folder / "signature.bin"
    raw.write_bytes(signature)
    run("openssl", "pkeyutl", "-verify", "-pubin", "-inkey", key, "-rawin",
        "-in", bundle, "-sigfile", raw)
    print(f"Verified Starnest {VERSION}: SHA-256 and Ed25519 signature.", flush=True)


def checkpoint(phase, peer):
    temp = RECEIPT.with_suffix(".tmp")
    temp.write_text(json.dumps({"version": VERSION, "digest": DIGEST, "phase": phase, "peer": peer}) + "\n")
    temp.replace(RECEIPT)


def current_install():
    if RECEIPT.is_file():
        state = json.loads(RECEIPT.read_text())
        if (state.get("version"), state.get("digest")) != (VERSION, DIGEST):
            abort("This system has another installation. Use the documented update procedure.")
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
    print("Open https://starnest.local on your setup computer. Match the portal certificate fingerprint below before trusting it.", flush=True)
    run("openssl", "x509", "-in", PUBLIC_CERT, "-noout", "-fingerprint", "-sha256")
    print(f"Public certificate for import: {PUBLIC_CERT}\nOn first visit, choose Set up with a passkey.")


def install(peer):
    with open("/run/lock/starnest-install.lock", "a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            abort("Another Starnest installation is running.")
        state = current_install()
        phase = state["phase"] if state else "new"
        if phase == "complete":
            ready()
            return
        if phase not in ("new", "files", "runtime", "portal"):
            abort("Unrecognized installation checkpoint.")
        if state and peer != state["peer"]:
            abort("Resume from the original setup computer or supply its IPv4 address with --setup-ip.")
        with tempfile.TemporaryDirectory(prefix="starnest-install-") as temp:
            folder = Path(temp)
            for name in ("starnest.tar.gz", "starnest.sha256", "starnest.sig"):
                run("curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
                    "--proto-redir", "=https", "--retry", "3", "--max-time", "120",
                    "--max-filesize", "67108864", "--output", folder / name, f"{DOWNLOAD}/{name}")
            verify(folder)
            # Extract into a private parent on the destination filesystem for an atomic move.
            with tempfile.TemporaryDirectory(dir=APP.parent, prefix=".starnest-") as staging:
                source = Path(staging) / "app"
                source.mkdir(mode=0o755)
                run("tar", "-xzf", folder / "starnest.tar.gz", "-C", source)
                run(sys.executable, "-IB", source / "scripts/check-platform.py")
                run(sys.executable, "-IB", source / "scripts/check-connectivity.py", "--setup-route", peer)
                STATE.mkdir(mode=0o700, exist_ok=True)
                if not state:
                    checkpoint("new", peer)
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
                                abort("Installed files differ from the signed release. Inspect them before continuing.")
            CONFIG.mkdir(mode=0o755, exist_ok=True)
            pinned = CONFIG / "release-signing.pub"
            if pinned.exists() and pinned.read_bytes() != PUBLIC_KEY:
                abort("The installed release key differs from the pinned key.")
            run("install", "-m", "0644", folder / "release-signing.pub", pinned)
            if phase == "new":
                checkpoint("files", peer)
                phase = "files"
            for before, after, command in [
                    ("files", "runtime", ["install-runtime.sh"]),
                    ("runtime", "portal", ["install-portal.sh", peer]),
                    ("portal", "services", ["install-video-security.sh"])]:
                if phase == before:
                    run("bash", APP / "scripts" / command[0], *command[1:], pass_fds=(lock.fileno(),))
                    phase = after
                    if after != "services":
                        checkpoint(after, peer)
            ready()
            checkpoint("complete", peer)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--setup-ip", help="IPv4 address of the computer used for first enrollment")
    args = parser.parse_args()
    if platform.system() != "Linux" or not Path("/run/systemd/system").is_dir() or not Path("/etc/debian_version").is_file():
        abort("Run this installer on a fresh Raspberry Pi OS or Debian-family system with systemd.")
    peer = args.setup_ip or os.environ.get("SSH_CONNECTION", "").split(" ")[0]
    if not peer:
        if not sys.stdin.isatty():
            abort("Use IPv4 SSH from the setup computer, or pass --setup-ip with its LAN address.")
        peer = input("LAN IPv4 address of the computer that will open the portal: ").strip()
    peer = destination_ip(peer)
    if os.geteuid() != 0:
        os.execvp("sudo", ["sudo", "--", "/usr/bin/python3", "-I", str(Path(__file__).resolve()), "--setup-ip", peer])
    os.environ["PATH"] = "/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin"
    os.umask(0o022)
    install(peer)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        abort(f"Installation stopped: {error}")
