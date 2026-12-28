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
recorder() {  # path, extra curl options
  local path=$1; shift
  inside curl --silent --show-error --fail --max-time 10 --unix-socket /run/starnest-media/control.sock "$@" "http://localhost/$path"
}
owner_settings() { jq -cS '{name: .bridge.name, timeout: (.platforms[] | select(.platform == "config").sessionTimeout)}' "$storage/config.json"; }
initialized() { last_start | grep 'Initializing NestAccfactory platform' >/dev/null; }

step 'Install the published release'
start
wait_for 1500 'the installation finishes' phase complete
versions
[[ $(portal setup -d '{"username":"owner","password":"synthetic-password"}' | jq .ok) == true ]]
wait_for 90 'the bridge runs' bridge_up

step 'Add the optional recorder'
inside bash /opt/starnest/scripts/install-media.sh
wait_for 60 'the recorder answers' recorder status >/dev/null
# The simulated card has less free space than the reserve, so keep the recorder from deleting the clip below.
recording=$(recorder status | jq -cS '.settings | .autoOverwrite = false')
recorder settings -H "Content-Type: application/json" -d "$recording" >/dev/null
clip=$(printf 'c%.0s' {1..32})
library=$root/var/lib/starnest-recordings
echo 'synthetic video' > "$library/$clip.mp4"
jq -n --arg id "$clip" --arg camera "$(printf 'a%.0s' {1..64})" \
  '{id: $id, cameraId: $camera, name: "Porch", categories: ["motion"], startedAt: 1766900000000, endedAt: 1766900010000, bytes: 16, storageBytes: 16}' \
  > "$library/$clip.json"
chown --reference="$library" "$library/$clip".*

step 'Configure the camera plugin without an account, and change the bridge name and sign-in timeout'
jq '.bridge.name = "Family bridge" | (.platforms[] | select(.platform == "config").sessionTimeout) = 86400 | .platforms += [{"platform":"NestAccfactory","name":"Nest","accounts":[],"devices":{"SYNTHETIC1":{"exclude":true}}}]' "$storage/config.json" > "$work/config.json"
cat "$work/config.json" > "$storage/config.json"
inside systemctl restart homebridge
wait_for 120 'the old camera plugin loads' loaded "$(installed homebridge-nest-accfactory)"
wait_for 60 'Apple Home can find the published release' discoverable
# Accfactory 1.0 ignores device settings keyed by serial number. 0.4.4 has already rewritten them as a list.
hidden() { jq -e '.platforms[] | select(.platform == "NestAccfactory").devices | arrays | any(.serialNumber == "SYNTHETIC1" and .exclude)' "$storage/config.json" >/dev/null; }
hidden
pairing=$(jq -S '.bridge | {username, pin}' "$storage/config.json")
identity=$(keys)
settings=$(owner_settings)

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

step 'The portal can check a new Google sign-in with the plugin'
# An incomplete account is refused before the plugin asks Google.
check="const {default: session} = await import('/var/lib/homebridge/node_modules/homebridge-nest-accfactory/dist/accounts/accountsession.js'); console.log(await session.testConnection({type: 'googlehome'}))"
[[ $(inside runuser -u starnest-web -- /opt/homebridge/bin/node --input-type=module -e "$check") == failed ]]

step 'The recorder runs the new version'
inside systemctl is-active starnest-media
recorder status | jq '{engine, storage}'
# The recorder keeps 5 GB free, which this card can't offer. It may report that, but nothing else.
recorder status | jq -e '.engine.error == "" or (.storage.freeBytes < .storage.reservedBytes and .engine.error == "Storage limit reached. Recording is paused.")'
# The recorder numbers every settings change, so compare only the owner's choices.
[[ $(recorder status | jq -cS '.settings | del(.settingsRevision)') == $(jq -cS 'del(.settingsRevision)' <<< "$recording") ]]
# Only the new recorder sends a summary. The clip saved by the previous version is still in it.
recorder clips | jq -e --arg id "$clip" '.summary.clips == 1 and .clips[0].id == $id'

step 'The account, the login and the Apple Home identity are still there'
rm "$work/cookies"
[[ $(portal login -d '{"username":"owner","password":"synthetic-password"}' | jq .ok) == true ]]
wait_for 90 'the bridge runs' bridge_up
[[ $(jq -S '.bridge | {username, pin}' "$storage/config.json") == "$pairing" ]]
[[ $(keys) == "$identity" ]]
[[ $(owner_settings) == "$settings" ]]
hidden
echo 'The update works.'
