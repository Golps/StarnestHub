#!/bin/bash
# Run as the account that owns this Homebridge prefix.
set -euo pipefail
prefix=${1:?Specify the Homebridge npm prefix}
scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd -P -- "$prefix"
python3 -B "$scripts/prepare-plugin-packages.py" .starnest-packages
# Relative file specs remain valid across symlink aliases and prefix moves.
npm install --omit=dev --save-exact --no-audit --no-fund \
  homebridge-nest-accfactory@1.0.0-beta.27 \
  ./.starnest-packages/homebridge-google-nest-sdm-1.1.25-starnest.2.tgz \
  ./.starnest-packages/ffmpeg-for-homebridge-2.2.2-starnest.2.tgz
