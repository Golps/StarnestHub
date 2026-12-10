#!/bin/bash
# Independent streaming identity: the recorder never receives the portal key.
set -euo pipefail
[[ $(id -u) == 0 ]] || exit 1
getent group starnest-streaming >/dev/null || groupadd --system starnest-streaming
usermod -a -G starnest-streaming starnest-recorder
install -d -o root -g starnest-streaming -m 750 /etc/starnest-media /etc/starnest-media/tls
if [[ ! -f /etc/starnest-media/tls/key.pem && ! -f /etc/starnest-media/tls/cert.pem ]]; then
  umask 077
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -sha256 -nodes -days 3650 -subj '/CN=starnest.local' -addext 'subjectAltName=DNS:starnest.local' -keyout /etc/starnest-media/tls/key.pem -out /etc/starnest-media/tls/cert.pem 2>/dev/null
fi
# Refuse incomplete or expired identities instead of silently changing trust.
openssl x509 -in /etc/starnest-media/tls/cert.pem -checkend 0 -noout >/dev/null
key_public=$(openssl pkey -in /etc/starnest-media/tls/key.pem -pubout 2>/dev/null | openssl dgst -sha256)
cert_public=$(openssl x509 -in /etc/starnest-media/tls/cert.pem -pubkey -noout | openssl dgst -sha256)
[[ "$key_public" == "$cert_public" ]] || { echo 'Streaming certificate and key do not match.' >&2; exit 1; }
chown root:starnest-streaming /etc/starnest-media/tls/{key,cert}.pem
chmod 640 /etc/starnest-media/tls/{key,cert}.pem
