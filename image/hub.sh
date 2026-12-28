# Shared by the card tests. Source it with the image as $1. It leaves the grown card mounted at $root.
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
work=$(mktemp -d /var/tmp/starnest-image.XXXXXX)
root=$work/root device= hub=
cleanup() {
  [[ -z $hub ]] || power_off
  ip link delete starnest0 2>/dev/null || true  # the kernel removes it late if only its namespace goes
  ip netns delete starnest 2>/dev/null || true
  iptables -t nat -D POSTROUTING -s 10.77.0.0/24 -j MASQUERADE 2>/dev/null || true
  iptables -D FORWARD -i starnest0 -j ACCEPT 2>/dev/null || true
  iptables -D FORWARD -o starnest0 -j ACCEPT 2>/dev/null || true
  umount "$root" 2>/dev/null || true
  [[ -z $device ]] || losetup --detach "$device"
  rm -rf -- "$work"
}
trap cleanup EXIT

# The hub gets a network of its own, because the test machine can already use ports 80 and 443.
ip netns add starnest
ip link add starnest0 type veth peer name eth0 netns starnest
ip address add 10.77.0.1/24 dev starnest0
ip link set starnest0 up
ip -n starnest address add 10.77.0.2/24 dev eth0
ip -n starnest link set lo up
ip -n starnest link set eth0 up
ip -n starnest route add default via 10.77.0.1
sysctl --quiet --write net.ipv4.ip_forward=1
iptables -t nat -A POSTROUTING -s 10.77.0.0/24 -j MASQUERADE
iptables -I FORWARD -i starnest0 -j ACCEPT
iptables -I FORWARD -o starnest0 -j ACCEPT

step() { printf '\n== %s\n' "$*"; }
start() {
  systemd-nspawn --quiet --directory "$root" --machine starnest --boot \
    --network-namespace-path=/run/netns/starnest --resolv-conf=bind-uplink --console=pipe \
    </dev/null >>"$work/console.log" 2>&1 &
  hub=$!
}
power_off() {  # returns once the hub is gone, so another one can start
  machinectl kill --signal=KILL starnest 2>/dev/null || kill -KILL "$hub" 2>/dev/null || true
  wait "$hub" 2>/dev/null || true
  hub=
  for ((i = 0; i < 30; i++)); do machinectl show starnest >/dev/null 2>&1 || return 0; sleep 1; done
}
wait_for() {  # seconds, description, command
  local limit=$((SECONDS + $1)) what=$2; shift 2
  until "$@"; do
    if ((SECONDS > limit)) || ! kill -0 "$hub" 2>/dev/null; then
      echo "Failed: $what" >&2
      inside sh -c 'cloud-init status --long; systemctl list-jobs; ps axf
        for unit in homebridge starnest-portal starnest-first-start; do journalctl --no-pager -u $unit -n 60; done' || tail -80 "$work/console.log"
      return 1
    fi
    sleep 1
  done
  echo "OK after ${SECONDS}s: $what"
}
inside() { systemd-run --quiet --machine starnest --wait --pipe "$@" </dev/null; }
request() { ip netns exec starnest curl "$@"; }
page() { request --silent --max-time 5 http://127.0.0.1/ | grep -q "$1"; }
phase() { grep -q "\"phase\": \"$1\"" "$root/var/lib/starnest-installer/install.json" 2>/dev/null; }
portal() {  # path, extra curl options
  local path=$1; shift
  request --silent --max-time 20 --cacert "$root/etc/starnest/tls/cert.pem" --resolve starnest.local:443:127.0.0.1 \
    --cookie "$work/cookies" --cookie-jar "$work/cookies" -H 'Content-Type: application/json' \
    -H 'Origin: https://starnest.local' "$@" "https://starnest.local/api/$path"
}
discoverable() { python3 -I "$repo/image/find-hub.py"; }
bridge_up() { [[ $(portal status | jq -r .bridge) == up ]]; }

step 'Make room, as a new card does by itself'
cp --sparse=always "$1" "$work/hub.img"
truncate -s +5G "$work/hub.img"
parted --script "$work/hub.img" resizepart 2 100%
device=$(losetup --find --show --partscan "$work/hub.img")
udevadm settle
e2fsck -fp "${device}p2" >/dev/null || [[ $? == 1 ]]
resize2fs "${device}p2" 2>/dev/null
mkdir "$root"
mount "${device}p2" "$root"
# A container has neither the card's partitions nor a clock to set.
sed -i 's/^[^#]/#&/' "$root/etc/fstab"
[[ -z $(cut -d: -f1,3 "$root/etc/passwd" | awk -F: '$2 >= 1000 && $2 < 60000 && $1 != "pi"') ]]
! ls "$root"/etc/ssh/ssh_host_* 2>/dev/null
