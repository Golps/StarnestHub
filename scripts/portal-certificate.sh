#!/bin/bash
# Create the portal's local HTTPS identity, or replace it with --renew.
# A renewed certificate must be trusted again on each device, so nothing renews it silently.
set -euo pipefail
[[ $(id -u) == 0 ]] || { echo 'Run as root on the hub.' >&2; exit 1; }
renew=false
if [[ ${1:-} == --renew ]]; then renew=true; shift; fi
tls=/etc/starnest/tls
hub_ip=${1:-$(ip -4 -o route get 192.0.2.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')}
python3 -c 'import ipaddress,sys; ipaddress.IPv4Address(sys.argv[1])' "$hub_ip"
if [[ ! -f $tls/key.pem ]] || $renew; then
  work=$(mktemp -d "$tls/.new.XXXXXX")
  trap 'rm -rf -- "$work"' EXIT
  # Apple requires the serverAuth purpose and at most 825 days. The certificate has
  # to be its own authority for iPhone to offer full trust, so it is limited to this
  # hub's names: a stolen hub key cannot vouch for any other site.
  cat > "$work/openssl.cnf" <<CONF
[req]
distinguished_name = subject
x509_extensions = portal
prompt = no
[subject]
CN = Starnest local portal
[portal]
subjectKeyIdentifier = hash
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,digitalSignature,keyCertSign
extendedKeyUsage = serverAuth
subjectAltName = DNS:starnest.local,IP:$hub_ip
nameConstraints = permitted;DNS:starnest.local,permitted;IP:$hub_ip/255.255.255.255
CONF
  (umask 077; openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -sha256 -nodes -days 820 \
    -config "$work/openssl.cnf" -keyout "$work/key.pem" -out "$work/cert.pem" 2>/dev/null)
  openssl x509 -in "$work/cert.pem" -noout -checkhost starnest.local >/dev/null
  mv -f "$work/key.pem" "$tls/key.pem"
  mv -f "$work/cert.pem" "$tls/cert.pem"
fi
chown root:starnest-web "$tls/key.pem" "$tls/cert.pem"
chmod 640 "$tls/key.pem"
chmod 644 "$tls/cert.pem"
if $renew; then
  # The hub may have a new address since installation. Accept it alongside the known names.
  if ! grep -qE "^STARNEST_HOSTS=(.*,)?${hub_ip//./\\.}(,|\$)" /etc/starnest/portal.env; then
    sed -i "s/^STARNEST_HOSTS=.*/&,$hub_ip/" /etc/starnest/portal.env
  fi
  install -D -m 0644 "$tls/cert.pem" /usr/local/share/starnest/portal.crt
  systemctl restart starnest-portal
  echo 'Renewed. Remove the old Starnest certificate from each device and trust this one:'
  openssl x509 -in "$tls/cert.pem" -noout -fingerprint -sha256 -enddate
fi
