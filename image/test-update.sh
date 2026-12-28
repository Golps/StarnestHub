#!/bin/bash
# Set up a hub with the latest published release, then update it to the one built from this checkout.
# Run npm run build first. Usage: sudo bash image/test-update.sh starnest.img. The image is not changed.
set -euo pipefail
. "$(dirname -- "${BASH_SOURCE[0]}")/hub.sh"
storage=$root/var/lib/homebridge
installed() { jq -r .version "$storage/node_modules/$1/package.json"; }
versions() { echo "Starnest $(jq -r .version "$root/opt/starnest/release.json"), Homebridge $(installed homebridge), Accfactory $(installed homebridge-nest-accfactory)"; }
# An update restarts Homebridge several times, so look only at what the last start logged.
last_start() { awk '/Started Homebridge v/ {log_ = ""} {log_ = log_ $0 "\n"} END {printf "%s", log_}' "$storage/homebridge.log"; }
loaded() { last_start | grep "Loaded plugin: homebridge-nest-accfactory@$1" >/dev/null; }
keys() { jq -S '{signSk, signPk, pairedClients}' "$storage"/persist/AccessoryInfo.*; }
initialized() { last_start | grep 'Initializing NestAccfactory platform' >/dev/null; }

step 'Install the published release'
start
wait_for 1500 'the installation finishes' phase complete
versions
[[ $(portal setup -d '{"username":"owner","password":"synthetic-password"}' | jq .ok) == true ]]
wait_for 90 'the bridge runs' bridge_up

step 'Configure the camera plugin without an account'
jq '.platforms += [{"platform":"NestAccfactory","name":"Nest","accounts":[]}]' "$storage/config.json" > "$work/config.json"
cat "$work/config.json" > "$storage/config.json"
inside systemctl restart homebridge
wait_for 120 'the old camera plugin loads' loaded "$(installed homebridge-nest-accfactory)"
if discoverable; then echo 'The published release can be found by Apple Home.'; else echo 'The published release can NOT be found by Apple Home.'; fi
jq -c '{advertiser: .bridge.advertiser}' "$storage/config.json"
grep 'mDNS' "$storage/homebridge.log" || true
pairing=$(jq -S '.bridge | {username, pin}' "$storage/config.json")
identity=$(keys)

step 'Update it to the release built from this checkout'
install -d "$root/root/release"
cp "$repo"/release/starnest.{tar.gz,sha256} "$root/root/release/"
: > "$storage/homebridge.log"
inside /usr/bin/python3 -I -B /opt/starnest/scripts/update.py --from /root/release
versions
[[ $(jq -r .version "$root/opt/starnest/release.json") == $(jq -r .version "$repo/package.json") ]]
wait_for 120 'Apple Home can find the bridge' discoverable
wait_for 60 'the new camera plugin loads' loaded "$(installed homebridge-nest-accfactory)"
wait_for 60 'the camera plugin starts' initialized
grep -q starnestExposeMotion "$storage/node_modules/homebridge-nest-accfactory/dist/plugins/camera.js"
if last_start | grep -i 'error\|ffmpeg binary\|Missing .* in ffmpeg\|requires'; then exit 1; fi

step 'The account, the login and the Apple Home identity are still there'
rm "$work/cookies"
[[ $(portal login -d '{"username":"owner","password":"synthetic-password"}' | jq .ok) == true ]]
wait_for 90 'the bridge runs' bridge_up
[[ $(jq -S '.bridge | {username, pin}' "$storage/config.json") == "$pairing" ]]
[[ $(keys) == "$identity" ]]
echo 'The update works.'
