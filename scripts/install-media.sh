#!/bin/bash
# Installs the reviewed optional recording service; both feature masters default off.
set -euo pipefail
[[ $EUID == 0 ]] || { echo 'Run the media installer as root.' >&2; exit 1; }
cd /opt/starnest
target=$(/usr/bin/python3 scripts/check-platform.py --media-target)
/usr/bin/python3 - "$target" <<'PY'
import json,hashlib,urllib.request,tarfile,io,os,sys
from pathlib import Path
info=json.loads(Path('runtime/media-dependency.json').read_text());asset=info['assets'][sys.argv[1]]
url=info['source']+'/releases/download/v'+info['version']+'/'+asset['file']
data=urllib.request.urlopen(url,timeout=90).read()
if hashlib.sha256(data).hexdigest()!=asset['sha256']:raise SystemExit('RTSP dependency checksum mismatch')
out=Path('vendor/bin');out.mkdir(parents=True,exist_ok=True)
with tarfile.open(fileobj=io.BytesIO(data),mode='r:gz') as archive:
 (out/'mediamtx').write_bytes(archive.extractfile('mediamtx').read());(out/'mediamtx.LICENSE').write_bytes(archive.extractfile('LICENSE').read())
os.chmod(out/'mediamtx',0o755)
PY
getent group starnest-media >/dev/null || groupadd --system starnest-media
id starnest-recorder >/dev/null 2>&1 || useradd --system --no-create-home --gid starnest-media --shell /usr/sbin/nologin starnest-recorder
bash scripts/install-streaming-tls.sh
usermod -a -G starnest-media homebridge
usermod -a -G starnest-media starnest-web
bash scripts/install-camera-policies.sh media
install -m 644 systemd/starnest-media.service /etc/systemd/system/starnest-media.service
install -d -m 755 /etc/systemd/system/starnest-media.service.d
recorder_uid=$(id -u starnest-recorder)
recorder_gid=$(getent group starnest-media | cut -d: -f3)
printf '[Service]\nTemporaryFileSystem=/var/lib/starnest-media-buffer:rw,size=48M,mode=0700,uid=%s,gid=%s\n' "$recorder_uid" "$recorder_gid" > /etc/systemd/system/starnest-media.service.d/buffer.conf
systemctl daemon-reload
systemctl enable starnest-media
systemctl restart homebridge starnest-portal starnest-media
for unit in starnest-media homebridge starnest-portal; do
  systemctl is-active --quiet "$unit" || { echo "Required service is inactive: $unit" >&2; exit 1; }
done
# During an upgrade the previous updater is still running. Wait here for the
# new recorder to answer, even when no camera is recording or streaming.
deadline=$((SECONDS + 180))
until curl --noproxy '*' --silent --fail --max-time 3 --unix-socket /run/starnest-media/control.sock http://localhost/status >/dev/null; do
  (( SECONDS < deadline )) || { echo 'The recording service did not answer after restart.' >&2; exit 1; }
  sleep 1
done
