#!/bin/bash
# Start a built card image like a new hub, on ARM64 Linux with systemd-nspawn, and set it up.
# Run npm run build first. Usage: sudo bash image/test.sh starnest.img. Uses ports 80 and 443. The image is not changed.
set -euo pipefail
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
work=$(mktemp -d /var/tmp/starnest-image.XXXXXX)
root=$work/root device= hub=
cleanup() {
  if [[ -n $hub ]]; then kill -KILL "$hub" 2>/dev/null || true; machinectl terminate starnest 2>/dev/null || true; sleep 2; fi
  umount "$root" 2>/dev/null || true
  [[ -z $device ]] || losetup --detach "$device"
  rm -rf -- "$work"
}
trap cleanup EXIT

step() { printf '\n== %s\n' "$*"; }
start() {
  systemd-nspawn --quiet --directory "$root" --machine starnest --boot --resolv-conf=bind-host --console=pipe \
    </dev/null >>"$work/console.log" 2>&1 &
  hub=$!
}
power_off() { machinectl kill --signal=KILL starnest 2>/dev/null || true; wait "$hub" 2>/dev/null || true; hub=; }
wait_for() {  # seconds, description, command
  local limit=$((SECONDS + $1)) what=$2; shift 2
  until "$@"; do
    if ((SECONDS > limit)); then
      echo "Timed out: $what" >&2
      inside sh -c 'cloud-init status --long; systemctl list-jobs; journalctl --no-pager -u starnest-first-start -u homebridge -u starnest-portal -n 120; ps axf' || tail -80 "$work/console.log"
      return 1
    fi
    sleep 1
  done
  echo "OK after ${SECONDS}s: $what"
}
inside() { systemd-run --quiet --machine starnest --wait --pipe "$@" </dev/null; }
page() { curl --silent --max-time 5 http://127.0.0.1/ | grep -q "$1"; }
phase() { grep -q "\"phase\": \"$1\"" "$root/var/lib/starnest-installer/install.json" 2>/dev/null; }
portal() {  # path, extra curl options
  local path=$1; shift
  curl --silent --max-time 20 --cacert "$root/etc/starnest/tls/cert.pem" --resolve starnest.local:443:127.0.0.1 \
    --cookie "$work/cookies" --cookie-jar "$work/cookies" -H 'Content-Type: application/json' \
    -H 'Origin: https://starnest.local' "$@" "https://starnest.local/api/$path"
}
bridge_up() { [[ $(portal status | jq -r .bridge) == up ]]; }

step 'Make room, as a new card does by itself'
cp --sparse=always "$1" "$work/hub.img"
truncate -s +5G "$work/hub.img"
parted --script "$work/hub.img" resizepart 2 100%
device=$(losetup --find --show --partscan "$work/hub.img")
udevadm settle
e2fsck -fp "${device}p2" >/dev/null || [[ $? == 1 ]]
resize2fs "${device}p2" 2>/dev/null
mkdir "$root"
mount "${device}p2" "$root"
# A container has neither the card's partitions nor a clock to set.
sed -i 's/^[^#]/#&/' "$root/etc/fstab"
[[ -z $(cut -d: -f1,3 "$root/etc/passwd" | awk -F: '$2 >= 1000 && $2 < 60000 && $1 != "pi"') ]]
! ls "$root"/etc/ssh/ssh_host_* 2>/dev/null

step 'Install the release built from this checkout'
install -d "$root/root/release" "$root/usr/lib/systemd/system/starnest-first-start.service.d"
cp "$repo"/release/starnest.{tar.gz,sha256} "$root/root/release/"
cat > "$root/root/install" <<'INSTALL'
set -e
cd /root/release
tar -xzf starnest.tar.gz scripts/install.py
python3 -I scripts/install.py --from .
INSTALL
cat > "$root/usr/lib/systemd/system/starnest-first-start.service.d/test.conf" <<'UNIT'
[Service]
ExecStart=
ExecStart=/usr/bin/python3 -I /usr/local/lib/starnest-first-start.py /root/install
UNIT

start
wait_for 180 'the progress page answers' page 'Waiting for the internet\|Setting up your hub'
wait_for 240 'the installer unpacks Homebridge' test -d "$root/opt/homebridge"
step 'Cut the power during the installation'
power_off
phase files
start
wait_for 180 'the progress page is back' page 'Waiting for the internet\|Setting up your hub\|Trying again'
wait_for 1500 'the installation finishes' phase complete
wait_for 60 'the welcome page takes over' page 'Your hub is ready'

step 'Set up the hub as its first visitor'
[[ $(portal bootstrap | jq .setup) == true ]]
[[ $(portal setup -d '{"username":"owner","password":"synthetic-password"}' | jq .ok) == true ]]
portal setup -d '{"username":"stranger","password":"synthetic-password"}' | grep -q 'already has an owner'
wait_for 90 'the bridge runs' bridge_up

step 'Recover a forgotten password'
code=$(inside /usr/bin/python3 /opt/starnest/scripts/create-recovery-code.py | grep -oE '[A-Za-z0-9_-]{43}')
[[ $(portal video-security/recover -d "{\"code\":\"$code\",\"password\":\"another-password\"}" | jq -r .username) == owner ]]
rm "$work/cookies"
portal login -d '{"username":"owner","password":"synthetic-password"}' | grep -q error
[[ $(portal login -d '{"username":"owner","password":"another-password"}' | jq .ok) == true ]]

step 'Restart the hub'
power_off
start
wait_for 120 'the welcome page is back' page 'Your hub is ready'
[[ $(portal bootstrap | jq .setup) == false ]]
[[ ! -e $root/etc/systemd/system/multi-user.target.wants/starnest-first-start.service ]]
cat "$root/etc/issue.d/starnest.issue"
echo 'The card image works.'
