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
import configparser, io, os, tempfile

path = Path('/etc/avahi/avahi-daemon.conf').resolve()
backup = Path('/var/lib/starnest-maintenance/avahi-daemon.conf')
env = Path('/etc/starnest/portal.env')
files = []
cfg = configparser.ConfigParser(interpolation=None)
if path.exists():
    original = path.read_bytes()
    if not backup.exists():
        backup.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        files.append((backup, original, 0o600))
    cfg.read_string(original.decode())
for section,values in {'server':{'host-name':'starnest','use-ipv4':'yes','use-ipv6':'no','disallow-other-stacks':'no'},'publish':{'publish-addresses':'yes','publish-aaaa-on-ipv4':'no','publish-hinfo':'no','publish-workstation':'no','disable-user-service-publishing':'no'},'reflector':{'enable-reflector':'no'},'wide-area':{'enable-wide-area':'no'}}.items():
 if not cfg.has_section(section):cfg.add_section(section)
 for key,value in values.items():cfg.set(section,key,value)
settings = io.StringIO()
cfg.write(settings, space_around_delimiters=False)
lines = env.read_text().splitlines()
found = False
for index,line in enumerate(lines):
 if line.startswith('STARNEST_HOSTS='):
  found=True;hosts=line.split('=',1)[1].strip().strip('"').split(',')
  if 'starnest.local' not in hosts:hosts.append('starnest.local')
  lines[index]='STARNEST_HOSTS='+','.join(hosts)
if not found:raise SystemExit('Review the portal allowed-host configuration before enabling passkeys.')
if not any(line.startswith('STARNEST_PASSKEY_RPID=')for line in lines):lines.append('STARNEST_PASSKEY_RPID=starnest.local')

# The updater does not roll back /etc. Finish every write, including the
# one-time backup, before replacing a working file on its own filesystem.
files.extend([(path, settings.getvalue().encode(), 0o644), (env, ('\n'.join(lines) + '\n').encode(), 0o600)])
staged = []
try:
    for target, contents, mode in files:
        with tempfile.NamedTemporaryFile(dir=target.parent, prefix='.starnest-config-', delete=False) as out:
            staged.append((Path(out.name), target))
            out.write(contents)
            out.flush()
            os.fchmod(out.fileno(), mode)
            os.fsync(out.fileno())
    for temp, target in staged:
        os.replace(temp, target)
finally:
    for temp, _ in staged:
        temp.unlink(missing_ok=True)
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
