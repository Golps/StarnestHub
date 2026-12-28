#!/bin/bash
# Enable a stable local-only hostname for WebAuthn; no cloud account or external tunnel.
set -euo pipefail
[[ $(id -u) == 0 && $(uname -s) == Linux ]] || { echo 'Run on the Linux hub as root.' >&2; exit 1; }
openssl x509 -in /etc/starnest/tls/cert.pem -noout -checkhost starnest.local >/dev/null || { echo 'The portal certificate must cover starnest.local.' >&2; exit 1; }
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y --no-install-recommends avahi-daemon
/usr/bin/python3 - <<'PY'
from pathlib import Path
import configparser,os,shutil
path=Path('/etc/avahi/avahi-daemon.conf');backup=Path('/var/lib/starnest-maintenance/avahi-daemon.conf')
if path.exists() and not backup.exists():
 backup.parent.mkdir(parents=True,exist_ok=True,mode=0o700);shutil.copyfile(path,backup);os.chmod(backup,0o600)
cfg=configparser.ConfigParser(interpolation=None);cfg.read(path)
for section,values in {'server':{'host-name':'starnest','use-ipv4':'yes','use-ipv6':'no','disallow-other-stacks':'no'},'publish':{'publish-addresses':'yes','publish-aaaa-on-ipv4':'no','publish-hinfo':'no','publish-workstation':'no','disable-user-service-publishing':'no'},'reflector':{'enable-reflector':'no'},'wide-area':{'enable-wide-area':'no'}}.items():
 if not cfg.has_section(section):cfg.add_section(section)
 for key,value in values.items():cfg.set(section,key,value)
with path.open('w')as f:cfg.write(f,space_around_delimiters=False)
os.chmod(path,0o644)
env=Path('/etc/starnest/portal.env');text=env.read_text();lines=text.splitlines();found=False
for index,line in enumerate(lines):
 if line.startswith('STARNEST_HOSTS='):
  found=True;hosts=line.split('=',1)[1].strip().strip('"').split(',')
  if 'starnest.local' not in hosts:hosts.append('starnest.local')
  lines[index]='STARNEST_HOSTS='+','.join(hosts)
if not found:raise SystemExit('Review the portal allowed-host configuration before enabling passkeys.')
if not any(line.startswith('STARNEST_PASSKEY_RPID=')for line in lines):lines.append('STARNEST_PASSKEY_RPID=starnest.local')
env.write_text('\n'.join(lines)+'\n');os.chmod(env,0o600)
PY
install -m 644 /opt/starnest/systemd/starnest-bridge-auth.service /etc/systemd/system/starnest-bridge-auth.service
install -m 644 /opt/starnest/systemd/starnest-bridge-auth.timer /etc/systemd/system/starnest-bridge-auth.timer
install -m 644 /opt/starnest/systemd/starnest-portal.service /etc/systemd/system/starnest-portal.service
systemctl daemon-reload
systemctl enable --now starnest-bridge-auth.timer
systemctl start starnest-bridge-auth.service
systemctl enable --now avahi-daemon
systemctl restart avahi-daemon
# Homebridge announces the bridge to Apple Home through Avahi. It gives up if Avahi refused it once.
systemctl restart homebridge starnest-portal
for unit in avahi-daemon homebridge starnest-portal; do
  systemctl is-active --quiet "$unit" || { echo "Required service is inactive: $unit" >&2; exit 1; }
done
printf '%s\n' 'Local hostname enabled. Open https://starnest.local and trust the existing hub certificate before enrolling a passkey.'

bash /opt/starnest/scripts/install-connectivity.sh
