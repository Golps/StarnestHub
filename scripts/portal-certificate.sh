#!/bin/bash
# Keep the portal's HTTPS identity current. Safe to run at any time: it changes
# nothing while the certificate is healthy. --renew starts over with a new identity.
#
# Devices trust the hub's own authority once. The authority signs the short-lived
# certificate that the portal shows, so renewing that needs nothing from anyone.
#   authority.pem, authority-key.pem  what devices trust, for ten years
#   cert.pem, key.pem                 what the portal shows, replaced every year
#   previous.pem                      vouches for the authority on devices that trust
#                                     the older certificate it took over from
set -euo pipefail
tls=${STARNEST_TLS_DIR:-/etc/starnest/tls}
public=${STARNEST_PUBLIC_CERT:-/usr/local/share/starnest/portal.crt}
[[ $(id -u) == 0 || -n ${STARNEST_TLS_DIR:-} ]] || { echo 'Run as root on the hub.' >&2; exit 1; }
start_over=false
if [[ ${1:-} == --renew ]]; then start_over=true; shift; fi
day=86400
work=$(mktemp -d "$tls/.new.XXXXXX")
trap 'rm -rf -- "$work"' EXIT

lasts() { openssl x509 -in "$1" -noout -checkend $(($2 * day)) >/dev/null 2>&1; }
serial() { echo "0x$(openssl rand -hex 16)"; }
pair() {  # certificate, key
  [[ -f $1 && -f $2 && $(openssl x509 -in "$1" -noout -pubkey) == "$(openssl pkey -in "$2" -pubout)" ]]
}
new_key() { (umask 077; openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$1" 2>/dev/null); }

# Hubs from 1.1.0 on made one certificate that every device accepts. Replacing it
# would mean trusting the hub again, so it stays until shortly before it expires.
keep_original() {
  ! $start_over && [[ ! -f $tls/authority.pem ]] && pair "$tls/cert.pem" "$tls/key.pem" &&
    lasts "$tls/cert.pem" 30 &&
    openssl x509 -in "$tls/cert.pem" -noout -ext extendedKeyUsage 2>/dev/null | grep -q 'TLS Web Server'
}

# The authority is limited to this hub's names, so a stolen key cannot vouch for other sites.
create_authority() {
  local hub_ip=$1 days
  python3 -c 'import ipaddress,sys; ipaddress.IPv4Address(sys.argv[1])' "$hub_ip"
  cat > "$work/authority.cnf" <<CONF
[req]
distinguished_name = subject
x509_extensions = authority
prompt = no
[subject]
CN = Starnest local portal
[authority]
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign
nameConstraints = critical,permitted;DNS:starnest.local,permitted;IP:$hub_ip/255.255.255.255
CONF
  new_key "$work/authority-key.pem"
  openssl req -x509 -new -key "$work/authority-key.pem" -sha256 -days 3650 -set_serial "$(serial)" \
    -config "$work/authority.cnf" -out "$work/authority.pem"
  # The old certificate can sign for the authority, so devices that trust it stay
  # connected until it expires. Its key is deleted afterwards.
  if ! $start_over && pair "$tls/cert.pem" "$tls/key.pem" && lasts "$tls/cert.pem" 1; then
    days=$((($(date -d "$(openssl x509 -in "$tls/cert.pem" -noout -enddate | cut -d= -f2)" +%s) - $(date +%s)) / day))
    openssl req -new -key "$work/authority-key.pem" -config "$work/authority.cnf" -out "$work/authority.csr"
    openssl x509 -req -in "$work/authority.csr" -CA "$tls/cert.pem" -CAkey "$tls/key.pem" -sha256 -days "$days" \
      -set_serial "$(serial)" -extfile "$work/authority.cnf" -extensions authority -out "$work/previous.pem" 2>/dev/null
  fi
  rm -f "$tls/previous.pem"
  if [[ -f $work/previous.pem ]]; then mv -f "$work/previous.pem" "$tls/previous.pem"; fi
  # Last, because its presence means that the rest is complete.
  mv -f "$work/authority-key.pem" "$tls/authority-key.pem"
  mv -f "$work/authority.pem" "$tls/authority.pem"
}

healthy() {
  pair "$tls/cert.pem" "$tls/key.pem" && lasts "$tls/cert.pem" 60 &&
    openssl verify -CAfile "$tls/authority.pem" -purpose sslserver -verify_hostname starnest.local "$tls/cert.pem" >/dev/null 2>&1 &&
    { [[ ! -f $tls/previous.pem ]] || lasts "$tls/previous.pem" 0; }
}

issue() {
  local address
  address=$(openssl x509 -in "$tls/authority.pem" -noout -ext nameConstraints | sed -n 's/.*IP:\([0-9.]*\)\/.*/\1/p')
  cat > "$work/portal.cnf" <<CONF
[req]
distinguished_name = subject
prompt = no
[subject]
CN = starnest.local
[portal]
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = serverAuth
subjectAltName = DNS:starnest.local,IP:$address
CONF
  new_key "$work/key.pem"
  openssl req -new -key "$work/key.pem" -config "$work/portal.cnf" -out "$work/portal.csr"
  # Apple accepts at most 825 days.
  openssl x509 -req -in "$work/portal.csr" -CA "$tls/authority.pem" -CAkey "$tls/authority-key.pem" -sha256 -days 397 \
    -set_serial "$(serial)" -extfile "$work/portal.cnf" -extensions portal -out "$work/cert.pem" 2>/dev/null
  openssl verify -CAfile "$tls/authority.pem" -purpose sslserver -verify_hostname starnest.local "$work/cert.pem" >/dev/null
  if [[ -f $tls/previous.pem ]]; then
    if lasts "$tls/previous.pem" 0; then cat "$tls/previous.pem" >> "$work/cert.pem"; else rm -f "$tls/previous.pem"; fi
  fi
  mv -f "$work/key.pem" "$tls/key.pem"
  mv -f "$work/cert.pem" "$tls/cert.pem"
}

changed=false trusted=$tls/cert.pem
if ! keep_original; then
  if $start_over || [[ ! -f $tls/authority.pem ]]; then
    create_authority "${1:-$(ip -4 -o route get 192.0.2.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')}"
  fi
  if ! healthy; then issue; changed=true; fi
  trusted=$tls/authority.pem
fi
if [[ $(id -u) == 0 ]]; then chown root:starnest-web "$tls"/*.pem; fi
chmod 640 "$tls"/*key.pem
chmod 644 "$trusted" "$tls/cert.pem"
cmp -s "$trusted" "$public" || install -D -m 0644 "$trusted" "$public"
if $changed && [[ -z ${STARNEST_TLS_DIR:-} ]] && systemctl is-active --quiet starnest-portal; then
  systemctl restart starnest-portal
fi
if $start_over; then
  echo 'The hub has a new identity. Remove the old Starnest certificate from each device and trust this one:'
  openssl x509 -in "$trusted" -noout -fingerprint -sha256
fi
