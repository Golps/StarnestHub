#!/bin/bash
# Start a built card image like a new hub, on ARM64 Linux with systemd-nspawn, and set it up.
# Run npm run build first. Usage: sudo bash image/test.sh starnest.img. The image is not changed.
set -euo pipefail
. "$(dirname -- "${BASH_SOURCE[0]}")/hub.sh"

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
wait_for 60 'Apple Home can find the bridge' discoverable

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
wait_for 90 'Apple Home can still find the bridge' discoverable
[[ ! -e $root/etc/systemd/system/multi-user.target.wants/starnest-first-start.service ]]
cat "$root/etc/issue.d/starnest.issue"
echo 'The card image works.'
