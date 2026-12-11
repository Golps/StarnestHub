#!/bin/bash
# Installs already-reviewed portal sources from /opt/starnest.
set -euo pipefail
if [[ $(id -u) != 0 || $# != 1 ]]; then
  echo 'Run as root with the administrator computer LAN IPv4 address.' >&2
  exit 1
fi
setup_ip=$1
scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
lan=$(/usr/bin/python3 -I -B "$scripts/check-connectivity.py" --setup-route "$setup_ip")
read -r hub_interface hub_ip <<< "$lan"
id starnest-web >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin starnest-web
install -d -m 750 -o root -g starnest-web /etc/starnest /etc/starnest/tls
interface_tmp=$(mktemp /etc/starnest/.lan-interface.XXXXXX)
printf '%s\n' "$hub_interface" > "$interface_tmp"
mv -f "$interface_tmp" /etc/starnest/lan-interface
if [[ ! -f /etc/starnest/tls/key.pem ]]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -sha256 -nodes -days 365 -subj '/CN=Starnest local portal' -addext "subjectAltName=DNS:starnest.local,IP:$hub_ip" -keyout /etc/starnest/tls/key.pem -out /etc/starnest/tls/cert.pem 2>/dev/null
fi
chown root:starnest-web /etc/starnest/tls/key.pem /etc/starnest/tls/cert.pem
chmod 640 /etc/starnest/tls/key.pem
chmod 644 /etc/starnest/tls/cert.pem
/usr/bin/python3 - "$hub_ip" "$setup_ip" <<'PYENV'
from pathlib import Path
import os, sys, tempfile
path = Path('/etc/starnest/portal.env')
existing = path.read_text().splitlines() if path.exists() else []
lines = [line for line in existing if not line.startswith(('STARNEST_HOSTS=', 'STARNEST_SETUP_IP='))]
lines.extend(['STARNEST_HOSTS=starnest.local,localhost,' + sys.argv[1], 'STARNEST_SETUP_IP=' + sys.argv[2]])
with tempfile.NamedTemporaryFile(mode='w', dir=path.parent, delete=False) as out:
    out.write('\n'.join(lines) + '\n')
os.replace(out.name, path)
PYENV
bash /opt/starnest/scripts/install-camera-policies.sh
install -m 644 /opt/starnest/systemd/starnest-portal.service /etc/systemd/system/starnest-portal.service
# Homebridge signs newly issued remembered sessions for up to 30 days.
runuser -u homebridge -- /usr/bin/python3 - <<'PYCONFIG'
from pathlib import Path
import json, os, tempfile
p=Path('/var/lib/homebridge/config.json')
d=json.loads(p.read_text())
ui=next(x for x in d['platforms'] if x['platform']=='config')
ui['sessionTimeout']=2592000
ui['host']='127.0.0.1'
d['bridge']['name']='Starnest'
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
if [[ -f /etc/systemd/system/homebridge.service.d/starnest-first-install.conf ]]; then
  rm -f /etc/systemd/system/homebridge.service.d/starnest-first-install.conf
  systemctl daemon-reload
fi
systemctl restart homebridge
systemctl daemon-reload
systemctl enable starnest-portal
systemctl restart starnest-portal
systemctl is-active --quiet starnest-portal
printf '%s\n' 'Starnest HTTPS portal started; browser certificate trust and account setup remain required.'
