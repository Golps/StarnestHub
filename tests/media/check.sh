#!/bin/bash
# Install the hub's plugins and MediaMTX in a temporary folder and run real video through them.
# Needs 64-bit Linux, internet access and ffprobe.
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
printf '%s\n' '{"name":"starnest-media-check","version":"1.0.0","private":true}' > "$work/package.json"
bash "$root/scripts/install-plugins.sh" "$work"
plugin=$work/node_modules/homebridge-nest-accfactory
python3 -B "$root/scripts/apply-camera-patches.py" --root "$plugin" --backup "$work/originals" --media
node "$root/tests/media/sign-in.mjs" "$plugin"
case "$(uname -m)" in x86_64) target=linux_amd64 ;; aarch64) target=linux_arm64 ;; *) echo 'Use 64-bit Linux.' >&2; exit 1 ;; esac
read -r url digest < <(node -p '
  const media = require(process.argv[1]), asset = media.assets[process.argv[2]];
  `${media.source}/releases/download/v${media.version}/${asset.file} ${asset.sha256}`' "$root/runtime/media-dependency.json" "$target")
curl --fail --silent --show-error --location --retry 3 -o "$work/mediamtx.tar.gz" "$url"
sha256sum --check --quiet <<< "$digest  $work/mediamtx.tar.gz"
tar -xzf "$work/mediamtx.tar.gz" -C "$work" mediamtx
node "$root/tests/media/stream.mjs" "$plugin" "$work/node_modules/ffmpeg-for-homebridge/ffmpeg" "$(command -v ffprobe)" "$work/mediamtx"
