#!/bin/bash
# One-time provisioning of an empty recording library. Existing files are never removed.
set -euo pipefail
umask 077
[[ $EUID == 0 && $# == 1 ]] || { echo 'Run as root with the path to an independently saved recovery key.' >&2; exit 1; }
recovery=$1
volume=/var/lib/starnest-vault/recordings.luks
key=/etc/starnest/recordings.key
recordings=/var/lib/starnest-recordings
size=220000000000
[[ -f $recovery && ! -L $recovery && $(stat -c %s "$recovery") == 32 ]] || { echo 'A 32-byte recovery key is required.' >&2; exit 1; }
[[ ! -e $volume && ! -e $key && ! -e /dev/mapper/starnest-recordings ]] || { echo 'Vault files already exist; inspect them before proceeding.' >&2; exit 1; }
[[ -d $recordings && ! -L $recordings ]] || { echo 'Recording directory is unavailable.' >&2; exit 1; }
mountpoint -q "$recordings" && { echo 'Recording directory is already mounted.' >&2; exit 1; }
free=$(df -B1 --output=avail /var/lib | tail -1 | tr -d ' ')
(( free >= size + 10000000000 )) || { echo 'Not enough free space for the vault and system reserve.' >&2; exit 1; }
command -v cryptsetup >/dev/null; command -v fallocate >/dev/null
systemctl stop starnest-media
if [[ -n $(find "$recordings" -mindepth 1 ! -type d -print -quit) ]]; then
 systemctl start starnest-media
 echo 'Existing recordings found; provisioning stopped without changing them.' >&2; exit 1
fi
install -d -m 700 /var/lib/starnest-vault
install -d -m 750 /etc/starnest
head -c 32 /dev/urandom > "$key"
chmod 600 "$key"
fallocate -l "$size" "$volume"
cryptsetup luksFormat --batch-mode --type luks2 --pbkdf pbkdf2 --iter-time 1000 --key-file "$key" "$volume"
cryptsetup luksAddKey --batch-mode --pbkdf pbkdf2 --iter-time 1000 --key-file "$key" "$volume" "$recovery"
cryptsetup open --test-passphrase --key-file "$recovery" "$volume"
cryptsetup luksHeaderBackup "$volume" --header-backup-file /var/lib/starnest-vault/header-backup.bin
cryptsetup open --key-file "$key" "$volume" starnest-recordings
mkfs.ext4 -q -m 0 /dev/mapper/starnest-recordings
mount -o nodev,nosuid,noexec /dev/mapper/starnest-recordings "$recordings"
chown starnest-recorder:starnest-media "$recordings"
chmod 700 "$recordings"
umount "$recordings"
cryptsetup close starnest-recordings
install -m 644 /opt/starnest/systemd/starnest-recordings-vault.service /etc/systemd/system/starnest-recordings-vault.service
install -d -m 755 /etc/systemd/system/starnest-media.service.d
install -m 644 /opt/starnest/systemd/starnest-recordings-vault.conf /etc/systemd/system/starnest-media.service.d/vault.conf
systemctl daemon-reload
systemctl start starnest-media
systemctl is-active --quiet starnest-media
mountpoint -q "$recordings"
printf 'Encrypted recording storage provisioned and recording service started.\n'
