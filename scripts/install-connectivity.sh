#!/bin/bash
set -euo pipefail
cd /opt/starnest
for unit in starnest-connectivity.service starnest-connectivity.timer; do
  install -o root -g root -m 644 "systemd/$unit" "/etc/systemd/system/$unit"
done
systemctl daemon-reload
systemctl enable --now starnest-connectivity.timer
