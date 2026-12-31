#!/usr/bin/env python3
"""Classify appliance connectivity and make bounded, layer-specific repairs."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import time
import urllib.error
import urllib.request

STATE = Path('/run/starnest-connectivity/status.json')
# The unprivileged portal reads this summary. It holds a fixed condition name and two timestamps.
HEALTH = Path('/run/starnest-connectivity/health.json')
LOG = Path('/var/lib/homebridge/homebridge.log')
LAN_CONFIG = Path('/etc/starnest/lan-interface')
GOOGLE = 'accounts.google.com'
# Written by the reviewed Device Access plugin, which keeps retrying by itself.
DEVICE_ACCESS_FAILURES = (b'could not execute device list request', b'google event delivery stopped',
                          b'could not reconnect to google')

# Accfactory names the account type, which is Google or Google Home.
ACCFACTORY_EVENTS = {b'token refresh failed': 'refresh', b'authorisation failed': 'signin',
                     b'successfully authorised': 'success', b'successfully performed token refresh': 'success'}
ACCFACTORY_SIGNIN = re.compile(b'(' + b'|'.join(ACCFACTORY_EVENTS) + b') using google (?:home )?account')


def run(*args, timeout=6):
    try:
        result = subprocess.run(args, capture_output=True, text=True, timeout=timeout, check=False)
        return result.returncode, result.stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return 1, ''


def auth_events(path, cursor):
    # The log can rotate or be truncated. Ignore pre-install/pre-boot history.
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValueError('Expected regular bridge log')
        end = info.st_size
        inode = info.st_ino
        if not cursor:
            return [inode, end], []
        start = cursor[1] if cursor[0] == inode and cursor[1] <= end else 0
        stream.seek(max(start, end - 131072))
        data = stream.read(end - stream.tell())
        complete = data.rfind(b'\n') + 1
        events = []
        for line in data[:complete].lower().splitlines():
            if any(phrase in line for phrase in DEVICE_ACCESS_FAILURES):
                if any(reason in line for reason in (b'invalid_grant', b'invalid_client', b'unauthorized_client', b'deleted_client')):
                    events.append('signin')
                elif b'http 403' in line or b'http 404' in line or b'permission_denied' in line:
                    events.append('access')
                else:
                    events.append('waiting')
            elif b'connected to google device access' in line:  # Also matches "Reconnected".
                events.append('success')
            elif match := ACCFACTORY_SIGNIN.search(line):
                events.append(ACCFACTORY_EVENTS[match[1]])
        return [inode, end - len(data) + complete], events


def interface_name(name):
    if not isinstance(name, str) or name == 'lo' or not re.fullmatch(r'[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,14}', name):
        raise ValueError('Expected a LAN interface name')
    return name


def hub_address():
    # An installed hub keeps its interface. A new one uses its way to the internet.
    code, raw = run('ip', '-j', '-4', 'addr', 'show', 'scope', 'global')
    found = {}
    for item in json.loads(raw or '[]') if not code else []:
        for entry in item.get('addr_info', []):
            if entry.get('local'):
                found.setdefault(item['ifname'], entry['local'])
    try:
        saved = LAN_CONFIG.read_text().strip()
    except FileNotFoundError:
        saved = None
    device = saved if saved in found else monitored_interface(None)
    if device not in found:
        raise ValueError('This hub has no IPv4 address on your home network')
    return interface_name(device), str(ipaddress.IPv4Address(found[device]))


def monitored_interface(previous):
    # A computer can be administered on Ethernet while using Wi-Fi as its
    # default uplink. Repair the uplink that actually lost its Internet route.
    code, raw = run('ip', '-j', '-4', 'route', 'show', 'default')
    if not code:
        routes = sorted(json.loads(raw or '[]'), key=lambda row: row.get('metric', 0))
        for route in routes:
            if route.get('dev') and route['dev'] != 'lo':
                return interface_name(route['dev'])
    if previous:
        return interface_name(previous)
    try:
        return interface_name(LAN_CONFIG.read_text().strip())
    except FileNotFoundError:
        return None


def network(interface):
    if not interface:
        return 'no-interface'
    try:
        carrier = Path('/sys/class/net', interface, 'carrier').read_text().strip()
    except OSError:
        return 'link-unavailable'
    if carrier != '1':
        return 'link-down'
    code, raw = run('ip', '-j', '-4', 'route', 'show', 'default', 'dev', interface)
    if code:
        return 'probe-unavailable'
    routes = json.loads(raw)
    if not routes:
        return 'no-route'
    gateway = routes[0].get('gateway')
    dns_ok = run('getent', 'ahostsv4', GOOGLE)[0] == 0
    if dns_ok:
        rc, response = run('curl', '--ipv4', '--noproxy', '*', '--silent', '--max-time', '5',
                           '-o', '/dev/null', '-w', '%{http_code}', 'https://' + GOOGLE + '/')
        if rc == 0 and response[:1] in ('2', '3'):
            return 'online'
    # A router can ignore ICMP. Only blame the LAN if neighbour discovery also fails.
    if gateway and run('ping', '-n', '-I', interface, '-c', '1', '-W', '1', gateway)[0]:
        _, neighbors = run('ip', '-j', 'neigh', 'show', 'to', gateway, 'dev', interface)
        if any({'FAILED', 'INCOMPLETE'} & set(entry.get('state', [])) for entry in json.loads(neighbors or '[]')):
            return 'gateway-unreachable'
    return 'google-unreachable' if dns_ok else 'dns-unavailable'


def appliance_condition(network_condition):
    # A stopped local service can recover even during a separate upstream outage.
    if network_condition not in ('online', 'google-unreachable'):
        return network_condition
    if run('systemctl', 'is-enabled', '--quiet', 'homebridge')[0]:
        return 'bridge-disabled' if network_condition == 'online' else network_condition
    if run('systemctl', 'is-active', '--quiet', 'homebridge')[0]:
        return 'bridge-inactive'
    if network_condition != 'online':
        return network_condition
    try:
        token = json.loads(Path('/run/starnest-bridge-auth/token.json').read_text())['token']
        request = urllib.request.Request('http://127.0.0.1:8581/api/status/homebridge',
                                         headers={'Authorization': 'Bearer ' + token})
        local = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with local.open(request, timeout=4) as response:
            status = json.load(response).get('status')
    except (FileNotFoundError, KeyError, ValueError, urllib.error.HTTPError):
        return 'bridge-status-unavailable'
    except OSError:
        return 'bridge-unresponsive'
    if status in ('ok', 'up'):
        return 'online'
    return 'bridge-unresponsive' if status in ('down', 'starting', 'pending') else 'bridge-status-unavailable'


def decide(state, condition, events, now):
    for event in events:
        if event == 'success':
            state.pop('last_refresh_error', None)
            state.pop('signin_needed', None)
            state.pop('device_access', None)
        elif event == 'signin':
            state['signin_needed'] = True
        elif event in ('access', 'waiting'):
            state['device_access'] = event
        elif event == 'refresh':
            state['last_refresh_error'] = now
    if condition == 'online':
        if state.get('signin_needed'):
            condition = 'google-signin-needed'
        elif now - state.get('last_refresh_error', -10000) <= 150:
            condition = 'google-refresh-failing'
        elif state.get('device_access'):
            condition = {'access': 'google-access-denied', 'waiting': 'google-devices-waiting'}[state['device_access']]
    previous = state.get('condition')
    if condition != previous:
        state['since'] = now
        state['samples'] = 0
    state['condition'] = condition
    state['samples'] = state.get('samples', 0) + 1
    actions = {
        'no-route': 'renew-network', 'gateway-unreachable': 'renew-network',
        'dns-unavailable': 'reset-resolver',
        'bridge-inactive': 'start-bridge', 'bridge-unresponsive': 'restart-bridge',
        # Explicit sign-in rejection needs the owner. It cannot be repaired
        # by periodically restarting an otherwise healthy bridge.
        'google-refresh-failing': 'restart-bridge'
    }
    action = actions.get(condition)
    if not action or state['samples'] < 4 or now - state['since'] < 180:
        return None
    family = 'bridge' if 'bridge' in action else action
    history = [t for t in state.get(family + '_actions', []) if now - t < 86400]
    cooldown = 3600 if family == 'bridge' else 900
    if history and (now - history[-1] < cooldown or len(history) >= (2 if family == 'bridge' else 6)):
        return None
    state[family + '_actions'] = history + [now]
    return action


def repair(action, interface):
    if action == 'renew-network':
        # NetworkManager is the default on current Raspberry Pi OS; use the
        # active profile so its Wi-Fi credentials and static settings survive.
        code, profile = run('nmcli', '-g', 'GENERAL.CON-UUID', 'device', 'show', interface)
        if not code and re.fullmatch(r'[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}', profile):
            return run('nmcli', '--wait', '0', 'connection', 'up', 'uuid', profile, 'ifname', interface)[0]
        code, _ = run('networkctl', 'reconfigure', interface)
        if code == 0:
            code, _ = run('networkctl', 'renew', interface)
        return code
    if action == 'reset-resolver':
        code, _ = run('resolvectl', 'flush-caches')
        if code:
            return run('nmcli', 'general', 'reload', 'dns-full')[0]
        return run('resolvectl', 'reset-server-features')[0]
    command = 'start' if action == 'start-bridge' else 'restart'
    return run('systemctl', '--no-block', command, 'homebridge.service')[0]


def save(state):
    temp = STATE.with_suffix('.tmp')
    temp.write_text(json.dumps(state) + '\n')
    temp.replace(STATE)


def publish(state, monotonic, wall):
    temp = HEALTH.with_suffix('.tmp')
    temp.write_text(json.dumps({'condition': state['condition'], 'checked': wall,
                                'since': wall - (monotonic - state['since'])}) + '\n')
    temp.chmod(0o644)
    temp.replace(HEALTH)


def main():
    state = json.loads(STATE.read_text()) if STATE.exists() else {}
    previous = state.get('condition')
    events = []
    try:
        state['cursor'], events = auth_events(LOG, state.get('cursor'))
    except (OSError, ValueError):
        pass
    interface = monitored_interface(state.get('interface'))
    state['interface'] = interface
    condition = appliance_condition(network(interface))
    now = int(time.monotonic())
    action = decide(state, condition, events, now)
    publish(state, now, int(time.time()))
    save(state)  # Record the attempt before starting a repair, including failed attempts.
    if previous != state['condition']:
        print('Connectivity:', state['condition'], flush=True)
    if action:
        code = repair(action, interface)
        print('Recovery:', action, 'requested' if code == 0 else 'command failed', flush=True)
        state['last_action'] = {'action': action, 'accepted': code == 0}
        save(state)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--hub-address', action='store_true', help='print the LAN interface and its IPv4 address')
    args = parser.parse_args()
    if args.hub_address:
        try:
            print(*hub_address())
        except (ValueError, KeyError, OSError) as err:
            parser.exit(1, f'Check the network connection: {err}.\n')
    else:
        main()
