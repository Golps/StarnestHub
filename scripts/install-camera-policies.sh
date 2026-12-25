#!/bin/bash
# Apply the reviewed camera patches as the user that owns the installed plugins.
set -euo pipefail
base=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
media=()
if [[ ${1:-} == media || -f /etc/systemd/system/starnest-media.service ]]; then media=(--media); fi
/usr/sbin/runuser -u homebridge -- /usr/bin/python3 -B "$base/apply-camera-patches.py" "${media[@]}"
