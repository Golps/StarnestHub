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

step 'Give the hub the kind of certificate that 1.0.0 made'
tls=$root/etc/starnest/tls
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -sha256 -nodes -days 300 -subj '/CN=Starnest local portal' \
  -addext 'subjectAltName=DNS:starnest.local' -keyout "$work/old-key.pem" -out "$work/old.pem" 2>/dev/null
cat "$work/old-key.pem" > "$tls/key.pem"
cat "$work/old.pem" > "$tls/cert.pem"
# Releases from 1.2.5 on already have an authority, which 1.0.0 did not.
rm -f "$tls"/{authority,authority-key,previous}.pem
inside systemctl restart starnest-portal
trusting() {  # certificate that a device trusts
  request --silent --output /dev/null --max-time 20 --cacert "$1" --resolve starnest.local:443:127.0.0.1 https://starnest.local/
}
wait_for 60 'a device that trusts it connects' trusting "$work/old.pem"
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

step 'The hub renews its certificate, and devices that trusted the old one stay connected'
trusting "$work/old.pem"
trusting "$tls/authority.pem"
if trusting /etc/ssl/certs/ca-certificates.crt; then exit 1; fi
inside systemctl is-active starnest-certificate.timer
before=$(cat "$tls/cert.pem")
inside systemctl start starnest-certificate.service
[[ $(cat "$tls/cert.pem") == "$before" ]]
# An interrupted renewal leaves a key without its certificate. The next check repairs it.
cat "$work/old-key.pem" > "$tls/key.pem"
inside systemctl start starnest-certificate.service
wait_for 60 'the portal is back with a new certificate' trusting "$tls/authority.pem"
[[ $(cat "$tls/cert.pem") != "$before" ]]

step 'The account, the login and the Apple Home identity are still there'
rm "$work/cookies"
[[ $(portal login -d '{"username":"owner","password":"synthetic-password"}' | jq .ok) == true ]]
wait_for 90 'the bridge runs' bridge_up
[[ $(jq -S '.bridge | {username, pin}' "$storage/config.json") == "$pairing" ]]
[[ $(keys) == "$identity" ]]
[[ $(owner_settings) == "$settings" ]]
hidden

# Above, the published updater did the work. Hubs run this checkout's updater for the release after it.
step 'This release can update itself, and the portal shows every step'
mkdir "$work/next"
(cd "$repo" && xargs cp --parents -t "$work/next" package.json scripts/{build-release.py,release-inputs.txt} < scripts/release-inputs.txt)
python3 "$work/next/scripts/build-release.py" 9999.0.0
cp "$work/next"/release/starnest.{tar.gz,sha256} "$root/root/release/"
inside install -d -m 755 /run/starnest-update
progress() {
  request --silent --max-time 3 --cacert "$tls/authority.pem" --resolve starnest.local:443:127.0.0.1 https://starnest.local/api/update-progress
}
(while sleep 0.5; do progress | jq -r 'select(. != null) | .step // .state' 2>/dev/null || true; done) > "$work/progress" &
watcher=$!
inside /usr/bin/python3 -I -B /opt/starnest/scripts/update.py --from /root/release
wait_for 60 'the portal reports the result' grep -qx done "$work/progress"
kill "$watcher"
uniq "$work/progress" | tee "$work/steps"
[[ $(paste -sd' ' "$work/steps") == 'install restart done' ]]
progress | jq -e '.version == "9999.0.0" and (has("message") | not)'
# The restarted portal forgets a sign-in that was not remembered.
rm "$work/cookies"
[[ $(portal login -d '{"username":"owner","password":"synthetic-password"}' | jq .ok) == true ]]
wait_for 90 'the bridge runs' bridge_up
echo 'The update works.'
