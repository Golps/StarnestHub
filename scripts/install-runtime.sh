#!/bin/bash
# Run on the target Linux appliance as root. No account secrets are embedded.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
[[ $EUID == 0 ]] || { echo 'Run the runtime installer as root.' >&2; exit 1; }
scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
target=$(python3 "$scripts/check-platform.py" --media-target)
apt-get update
apt-get install -y ca-certificates curl gpg openssl iproute2 iputils-ping
install -d -m 755 /usr/share/keyrings
key_tmp=$(mktemp)
trap 'rm -f "$key_tmp"' EXIT
curl --fail --location --proto '=https' --proto-redir '=https' https://repo.homebridge.io/KEY.gpg -o "$key_tmp"
gpg --batch --yes --dearmor --output /usr/share/keyrings/homebridge.gpg "$key_tmp"
printf '%s\n' 'deb [signed-by=/usr/share/keyrings/homebridge.gpg] https://repo.homebridge.io stable main' > /etc/apt/sources.list.d/homebridge.list
apt-get update
# The upstream package starts its setup UI during installation. On a fresh
# machine, keep that process in a loopback-only namespace until the portal
# installer has persisted the private administration listener.
if [[ $(dpkg-query -W -f='${db:Status-Status}' homebridge 2>/dev/null || true) != installed ]]; then
  install -d -m 755 /etc/systemd/system/homebridge.service.d
  printf '[Service]\nPrivateNetwork=yes\n' > /etc/systemd/system/homebridge.service.d/starnest-first-install.conf
  systemctl daemon-reload
fi
apt-get install -y homebridge
node=/opt/homebridge/bin/node
runtime=$("$node" -p 'process.arch + ":" + process.versions.node.split(".")[0]')
case "$target/$runtime" in
  linux_armv7/arm:22|linux_arm64/arm64:22|linux_arm64/arm64:24|linux_arm64/arm64:26|linux_amd64/x64:22|linux_amd64/x64:24|linux_amd64/x64:26) ;;
  *) echo "Unsupported Homebridge Node.js architecture/version for $target: $runtime" >&2; exit 1 ;;
esac
# Accfactory 1.0 needs these. An older package would only fail once the bridge starts.
bridge=/var/lib/homebridge/node_modules/homebridge/package.json
"$node" -e '
  const [node, bridge] = [process.versions.node, require(process.argv[1]).version];
  const older = (version, minimum) => version.localeCompare(minimum, undefined, {numeric: true}) < 0;
  if (older(node, "22.20.0") || older(bridge, "2.6.0")) {
    console.error(`Homebridge 2.6.0 and Node.js 22.20.0 or later are required. This hub has ${bridge} and ${node}.`);
    process.exit(1);
  }' "$bridge"
runuser -u homebridge -- env PATH=/opt/homebridge/bin:/usr/local/bin:/usr/bin:/bin \
  bash "$(dirname -- "${BASH_SOURCE[0]}")/install-plugins.sh" /var/lib/homebridge
ffmpeg=/var/lib/homebridge/node_modules/ffmpeg-for-homebridge/ffmpeg
if [[ ! -x $ffmpeg ]]; then
  echo 'Camera dependency did not provide an executable; do not claim camera readiness.' >&2
  exit 1
fi
runuser -u homebridge -- "$ffmpeg" -version | sed -n '1p'
encoders=$(runuser -u homebridge -- "$ffmpeg" -hide_banner -encoders 2>&1)
for codec in libx264 libfdk_aac libspeex libopus; do
  if ! grep -q "$codec" <<< "$encoders"; then
    echo "Required encoder missing: $codec" >&2
    exit 1
  fi
done
# Make the reviewed binary available at the plugin's documented default lookup path.
ln -sfn "$ffmpeg" /usr/local/bin/ffmpeg
bash "$(dirname -- "${BASH_SOURCE[0]}")/install-camera-policies.sh"
systemctl restart homebridge
systemctl is-active --quiet homebridge
printf '%s\n' 'Runtime installed. Google account configuration and Apple Home pairing remain required.'
