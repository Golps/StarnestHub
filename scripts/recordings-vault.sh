#!/bin/bash
# Mount only the designated encrypted recording volume; never create a vault here.
set -euo pipefail
volume=/var/lib/starnest-vault/recordings.luks
key=/etc/starnest/recordings.key
target=/var/lib/starnest-recordings
mapper=starnest-recordings
case "${1:-}" in
 open)
  [[ -f $volume && ! -L $volume && -f $key && ! -L $key ]] || { echo 'Encrypted recording volume or local key unavailable.' >&2; exit 1; }
  if mountpoint -q "$target"; then
   [[ $(findmnt -n -o SOURCE --target "$target") == "/dev/mapper/$mapper" ]] || { echo 'Unexpected recording mount.' >&2; exit 1; }
   exit 0
  fi
  [[ ! -e /dev/mapper/$mapper ]] || { echo 'Recording mapper already exists without its mount.' >&2; exit 1; }
  cryptsetup open --type luks --key-file "$key" "$volume" "$mapper"
  if ! mount -o nodev,nosuid,noexec "/dev/mapper/$mapper" "$target"; then cryptsetup close "$mapper" || true; exit 1; fi
  ;;
 close)
  if mountpoint -q "$target"; then
   [[ $(findmnt -n -o SOURCE --target "$target") == "/dev/mapper/$mapper" ]] || exit 1
   umount "$target"
  fi
  if [[ -e /dev/mapper/$mapper ]]; then cryptsetup close "$mapper"; fi
  ;;
 *) echo 'Use open or close.' >&2; exit 2;;
esac
