#!/bin/bash
# Use an isolated prefix so the appliance, personal accounts, and global npm are never needed.
set -euo pipefail
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
prefix=$(mktemp -d)
trap 'rm -rf -- "$prefix"' EXIT
printf '%s\n' '{"name":"starnest-integration-check","version":"1.0.0","private":true}' > "$prefix/package.json"
export npm_config_ignore_scripts=true npm_config_os=linux npm_config_cpu=arm
bash "$root/scripts/install-plugins.sh" "$prefix"
cd -P -- "$prefix"
npm ls --all --json > /dev/null
npm ls protobufjs tar
npm audit --omit=dev --audit-level=low
node "$root/tests/runtime/device-access.cjs" "$prefix"
