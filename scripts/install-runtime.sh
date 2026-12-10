#!/bin/bash
# Run on the target Linux appliance as root. No account secrets are embedded.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
if [[ $(id -u) != 0 || $(uname -s) != Linux || $(dpkg --print-architecture) != armhf ]]; then
  echo 'Run as root on the approved ARMv7 Linux appliance.' >&2
  exit 1
fi
if ! tr '\0' '\n' < /proc/device-tree/compatible | grep -Fx 'xunlong,orangepi-zero' >/dev/null; then
  echo 'Unexpected board; inspect before installing.' >&2
  exit 1
fi
apt-get update
apt-get install -y ca-certificates curl gpg
install -d -m 755 /usr/share/keyrings
key_tmp=$(mktemp)
trap 'rm -f "$key_tmp"' EXIT
curl --fail --location --proto '=https' --proto-redir '=https' https://repo.homebridge.io/KEY.gpg -o "$key_tmp"
gpg --batch --yes --dearmor --output /usr/share/keyrings/homebridge.gpg "$key_tmp"
printf '%s\n' 'deb [signed-by=/usr/share/keyrings/homebridge.gpg] https://repo.homebridge.io stable main' > /etc/apt/sources.list.d/homebridge.list
apt-get update
apt-get install -y homebridge
node=/opt/homebridge/bin/node
if [[ $($node -p 'process.versions.node.split(".")[0]') != 22 ]]; then
  echo 'Expected supported Node.js 22 on ARMv7; stop before plugin installation.' >&2
  exit 1
fi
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
