#!/usr/bin/env python3
"""Read-only platform check shared by both native package installers."""
import argparse
import platform
import shutil
import subprocess
from pathlib import Path


def media_target(architecture, machine):
    # dpkg describes userspace. A Pi can use a 64-bit kernel with 32-bit packages.
    if architecture == 'armhf' and machine in ('armv7l', 'armv8l', 'aarch64'):
        return 'linux_armv7'
    if architecture == 'arm64' and machine == 'aarch64':
        return 'linux_arm64'
    if architecture == 'amd64' and machine == 'x86_64':
        return 'linux_amd64'
    raise ValueError(f'Unsupported userspace/CPU: {architecture}/{machine}. '
                     'Use ARMv7 hard-float, ARM64 or x86-64. ARMv6 Pi models cannot run the pinned camera stack.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--media-target', action='store_true', help='print the MediaMTX asset key')
    args = parser.parse_args()
    if (platform.system() != 'Linux' or not Path('/etc/debian_version').is_file()
            or not Path('/run/systemd/system').is_dir()
            or not all(shutil.which(tool) for tool in ('dpkg', 'apt-get', 'systemctl'))):
        raise SystemExit('Use a booted Debian-family Linux system with apt and systemd.')
    arch = subprocess.check_output(['dpkg', '--print-architecture'], text=True).strip()
    try:
        target = media_target(arch, platform.machine())
    except ValueError as err:
        raise SystemExit(str(err))
    print(target if args.media_target else f'Compatible installer target: {arch} ({target}).')


if __name__ == '__main__':
    main()
