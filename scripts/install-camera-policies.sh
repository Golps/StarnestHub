#!/bin/bash
# Apply reviewed patches as the user that owns the installed plugins.
set -euo pipefail
base=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
backup=/var/lib/homebridge/.starnest-plugin-originals
legacy=/var/lib/starnest-maintenance/nest-accfactory-0.4.4
as_bridge=(/usr/sbin/runuser -u homebridge --)
"${as_bridge[@]}" mkdir -p -m 0700 "$backup"
# Older releases stored verified originals in a root-owned directory. Only
# hand these specific source files to the account that owns the new backup.
for module in camera floodlight system; do
  if [[ -f "$legacy/$module.js" ]] && ! "${as_bridge[@]}" test -e "$backup/$module.js"; then
    "${as_bridge[@]}" sh -c 'umask 077; cat > "$1"' sh "$backup/$module.js" < "$legacy/$module.js"
  fi
done
for policy in policy performance; do
  "${as_bridge[@]}" /usr/bin/python3 -B "$base/apply-camera-$policy.py" --backup "$backup"
done
if [[ ${1:-} == media || -f /etc/systemd/system/starnest-media.service ]]; then
  "${as_bridge[@]}" /usr/bin/python3 -B "$base/apply-camera-media.py" --backup "$backup"
fi
