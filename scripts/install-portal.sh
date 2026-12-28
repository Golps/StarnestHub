#!/bin/bash
# Installs already-reviewed portal sources from /opt/starnest.
set -euo pipefail
# The updater in 1.1.0 passes an address here. It is no longer needed.
[[ $(id -u) == 0 ]] || { echo 'Run as root on the hub.' >&2; exit 1; }
scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
lan=$(/usr/bin/python3 -I -B "$scripts/check-connectivity.py" --hub-address)
read -r hub_interface hub_ip <<< "$lan"
id starnest-web >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin starnest-web
install -d -m 750 -o root -g starnest-web /etc/starnest /etc/starnest/tls
interface_tmp=$(mktemp /etc/starnest/.lan-interface.XXXXXX)
printf '%s\n' "$hub_interface" > "$interface_tmp"
mv -f "$interface_tmp" /etc/starnest/lan-interface
bash "$scripts/portal-certificate.sh" "$hub_ip"
/usr/bin/python3 - "$hub_ip" <<'PYENV'
from pathlib import Path
import os, sys, tempfile
path = Path('/etc/starnest/portal.env')
existing = path.read_text().splitlines() if path.exists() else []
lines = [line for line in existing if not line.startswith('STARNEST_HOSTS=')]
lines.append('STARNEST_HOSTS=starnest.local,localhost,' + sys.argv[1])
with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as out:
    out.write('\n'.join(lines) + '\n')
os.replace(out.name, path)
PYENV
bash /opt/starnest/scripts/install-camera-policies.sh
install -m 644 /opt/starnest/systemd/starnest-portal.service /etc/systemd/system/starnest-portal.service
for unit in starnest-update.service starnest-update.path starnest-certificate.service starnest-certificate.timer; do
  install -m 644 "/opt/starnest/systemd/$unit" "/etc/systemd/system/$unit"
done
# Set Starnest defaults while bootstrapping Homebridge. Reinstalling the
# portal or upgrading an existing hub keeps the owner's settings.
first_install=/etc/systemd/system/homebridge.service.d/starnest-first-install.conf
runuser -u homebridge -- /usr/bin/python3 - "$first_install" <<'PYCONFIG'
from pathlib import Path
import json, os, stat, sys, tempfile
p=Path('/var/lib/homebridge/config.json')
d=json.loads(p.read_text())
ui=next(x for x in d['platforms'] if x['platform']=='config')
if Path(sys.argv[1]).is_file():
    ui['sessionTimeout']=2592000
    d['bridge']['name']='Starnest'
elif ui.get('host')=='127.0.0.1':
    existing=p.lstat()
    if existing.st_mode==(stat.S_IFREG | 0o600) and existing.st_uid==os.geteuid():
        raise SystemExit(0)
ui['host']='127.0.0.1'
with tempfile.NamedTemporaryFile(mode='w', dir=p.parent, delete=False) as out:
    name = out.name
    try:
        json.dump(d, out, indent=2)
        out.write('\n')
        out.flush()
        os.fsync(out.fileno())
        os.replace(name, p)
    finally:
        Path(name).unlink(missing_ok=True)
PYCONFIG
# Restore HomeKit and Google networking only after the UI binds to loopback.
if [[ -f $first_install ]]; then
  rm -f "$first_install"
  systemctl daemon-reload
fi
systemctl restart homebridge
systemctl daemon-reload
systemctl enable starnest-portal
systemctl enable --now starnest-update.path starnest-certificate.timer
systemctl restart starnest-portal
systemctl is-active --quiet starnest-portal
printf '%s\n' 'Starnest portal started.'
