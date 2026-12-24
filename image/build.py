#!/usr/bin/env python3
"""Make the Starnest card image from the current Raspberry Pi OS Lite. Run as root on Linux.

It adds the first-start service and nothing else: no accounts, passwords, keys or Starnest code.
Writes starnest.img.xz and starnest.rpi-imager-manifest, which opens the image in Raspberry Pi Imager.
"""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
VERSION = json.loads((HERE.parent / "package.json").read_text())["version"]
CATALOG = "https://downloads.raspberrypi.com/os_list_imagingutility_v4.json"
RELEASE = f"https://github.com/Golps/StarnestHub/releases/download/{VERSION}"
ICON = f"https://raw.githubusercontent.com/Golps/StarnestHub/{VERSION}/portal/public/apple-touch-icon.png"


def run(*args, **options):
    return subprocess.run([str(arg) for arg in args], check=True, **options)


def download(url, target):
    run("curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--proto-redir", "=https",
        "--retry", "3", "-o", target, url)


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def raspberry_pi_os(catalog):
    """Find the current 64-bit Lite system that Raspberry Pi Imager itself offers."""
    def systems(entries):
        for entry in entries:
            yield from systems(entry.get("subitems", []))
            if "raspios_lite_arm64/" in entry.get("url", ""):
                yield entry
    return max(systems(catalog["os_list"]), key=lambda entry: entry["release_date"])


def manifest(catalog, system, image, archive):
    supported = set(system["devices"])
    return {
        "imager": {"devices": [d for d in catalog["imager"]["devices"] if supported.intersection(d.get("tags") or [])]},
        "os_list": [{
            **{key: system[key] for key in ("devices", "init_format", "capabilities", "architecture") if key in system},
            "name": "Starnest",
            "description": "Bring supported Google Nest devices into Apple Home. Installs the latest version when it starts.",
            "icon": ICON,
            "website": "https://github.com/Golps/StarnestHub",
            "url": f"{RELEASE}/{archive.name}",
            "release_date": system["release_date"],
            "extract_size": image.stat().st_size,
            "extract_sha256": digest(image),
            "image_download_size": archive.stat().st_size,
            "image_download_sha256": digest(archive),
        }],
    }


@contextmanager
def mounted(image, folder):
    device = run("losetup", "--find", "--show", "--partscan", image, stdout=subprocess.PIPE, text=True).stdout.strip()
    try:
        run("udevadm", "settle")
        run("mount", device + "p2", folder)
        try:
            yield folder
        finally:
            run("umount", folder)
    finally:
        run("losetup", "--detach", device)


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def customize(root):
    shutil.copyfile(HERE / "first-start.py", root / "usr/local/lib/starnest-first-start.py")
    # The installer treats starnest units in /etc as an existing installation.
    unit = "usr/lib/systemd/system/starnest-first-start.service"
    shutil.copyfile(HERE / "starnest-first-start.service", root / unit)
    (root / "etc/systemd/system/multi-user.target.wants/starnest-first-start.service").symlink_to("/" + unit)
    # The progress page needs the hub's name before the installer runs.
    avahi = root / "etc/avahi/avahi-daemon.conf"
    text = avahi.read_text()
    if text.count("[server]\n") != 1:
        raise SystemExit("Raspberry Pi OS changed its Avahi configuration. Review image/build.py.")
    avahi.write_text(text.replace("[server]\n", "[server]\nhost-name=starnest\n"))
    write(root / "etc/hostname", "starnest\n")
    hosts = root / "etc/hosts"
    hosts.write_text(hosts.read_text().replace("raspberrypi", "starnest"))
    # Without a keyboard, nobody can answer the console's account questions. The
    # documented userconf.txt file on the card still creates an account.
    if not (root / "usr/lib/systemd/system/userconfig.service").exists():
        raise SystemExit("Raspberry Pi OS changed its first-boot questions. Review image/build.py.")
    write(root / "etc/systemd/system/userconfig.service.d/starnest.conf",
          "[Unit]\nConditionPathExists=|/boot/firmware/userconf.txt\nConditionPathExists=|/boot/firmware/userconf\n")


def main():
    if os.geteuid() or len(sys.argv) != 2:
        raise SystemExit("Usage: sudo python3 image/build.py OUTPUT_FOLDER")
    out = Path(sys.argv[1]).resolve()
    out.mkdir(parents=True, exist_ok=True)
    download(CATALOG, out / "catalog.json")
    catalog = json.loads((out / "catalog.json").read_text())
    (out / "catalog.json").unlink()
    system = raspberry_pi_os(catalog)
    print("Base:", system["url"], flush=True)
    image, archive = out / "starnest.img", out / "starnest.img.xz"
    download(system["url"], archive)
    run("xz", "--decompress", "--force", archive)
    if digest(image) != system["extract_sha256"]:
        raise SystemExit("The Raspberry Pi OS download does not match its published checksum.")
    with tempfile.TemporaryDirectory() as folder, mounted(image, folder):
        customize(Path(folder))
    run("xz", "--threads=0", "--keep", "--force", image)
    card = manifest(catalog, system, image, archive)
    # Imager hides an image without a matching device and asks for Wi-Fi only with a known format.
    if not card["imager"]["devices"] or card["os_list"][0].get("init_format", "none") == "none":
        raise SystemExit("Raspberry Pi Imager's catalog changed. Review image/build.py.")
    (out / "starnest.rpi-imager-manifest").write_text(json.dumps(card, indent=2) + "\n")
    print([device["name"] for device in card["imager"]["devices"]], json.dumps(card["os_list"][0], indent=2), sep="\n")
    print(f"Built {archive.name}: {archive.stat().st_size / 1e6:.0f} MB.")


if __name__ == "__main__":
    main()
