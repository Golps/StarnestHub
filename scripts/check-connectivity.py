#!/usr/bin/env python3
"""Classify appliance connectivity and make bounded, layer-specific repairs."""
import ipaddress
import json
import os
from pathlib import Path
import stat
import subprocess
import time
import urllib.error
import urllib.request

STATE = Path('/run/starnest-connectivity/status.json')
LOG = Path('/var/lib/homebridge/homebridge.log')
INTERFACE = 'end0'
GOOGLE = 'accounts.google.com'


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
            if b'token refresh failed using google account' in line:
                events.append('refresh')
            elif b'authorisation failed using google account' in line:
                events.append('signin')
            elif b'successfully authorised using google account' in line or b'successfully performed token refresh using google account' in line:
                events.append('success')
        return [inode, end - len(data) + complete], events


def network():
    if Path('/sys/class/net', INTERFACE, 'carrier').read_text().strip() != '1':
        return 'ethernet-unplugged'
    code, raw = run('ip', '-j', '-4', 'route', 'show', 'default', 'dev', INTERFACE)
    if code:
        return 'probe-unavailable'
    routes = json.loads(raw)
    if not routes:
        return 'no-route'
    gateway = str(ipaddress.IPv4Address(routes[0]['gateway']))
    dns_ok = run('getent', 'ahostsv4', GOOGLE)[0] == 0
    if dns_ok:
        rc, response = run('curl', '--ipv4', '--noproxy', '*', '--silent', '--max-time', '5',
                           '-o', '/dev/null', '-w', '%{http_code}', 'https://' + GOOGLE + '/')
        if rc == 0 and response[:1] in ('2', '3'):
            return 'online'
    # A router can ignore ICMP. Only blame the LAN if neighbour discovery also fails.
    if run('ping', '-n', '-I', INTERFACE, '-c', '1', '-W', '1', gateway)[0]:
        _, neighbors = run('ip', '-j', 'neigh', 'show', 'to', gateway, 'dev', INTERFACE)
        if any({'FAILED', 'INCOMPLETE'} & set(entry.get('state', [])) for entry in json.loads(neighbors or '[]')):
            return 'gateway-unreachable'
    return 'google-unreachable' if dns_ok else 'dns-unavailable'


def bridge():
    if run('systemctl', 'is-enabled', '--quiet', 'homebridge')[0]:
        return 'bridge-disabled'
    if run('systemctl', 'is-active', '--quiet', 'homebridge')[0]:
        return 'bridge-inactive'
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
        elif event == 'signin':
            state['signin_needed'] = True
        elif event == 'refresh':
            state['last_refresh_error'] = now
    if condition == 'online':
        if state.get('signin_needed'):
            condition = 'google-signin-needed'
        elif now - state.get('last_refresh_error', -10000) <= 150:
            condition = 'google-refresh-failing'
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
        'google-refresh-failing': 'restart-bridge', 'google-signin-needed': 'restart-bridge'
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


def repair(action):
    if action == 'renew-network':
        code, _ = run('networkctl', 'reconfigure', INTERFACE)
        if code == 0:
            code, _ = run('networkctl', 'renew', INTERFACE)
        return code
    if action == 'reset-resolver':
        code, _ = run('resolvectl', 'flush-caches')
        return code or run('resolvectl', 'reset-server-features')[0]
    command = 'start' if action == 'start-bridge' else 'restart'
    return run('systemctl', '--no-block', command, 'homebridge.service')[0]


def save(state):
    temp = STATE.with_suffix('.tmp')
    temp.write_text(json.dumps(state) + '\n')
    temp.replace(STATE)


def main():
    state = json.loads(STATE.read_text()) if STATE.exists() else {}
    previous = state.get('condition')
    events = []
    try:
        state['cursor'], events = auth_events(LOG, state.get('cursor'))
    except (OSError, ValueError):
        pass
    condition = network()
    if condition == 'online':
        condition = bridge()
    action = decide(state, condition, events, int(time.monotonic()))
    save(state)  # Record the attempt before starting a repair, including failed attempts.
    if previous != state['condition']:
        print('Connectivity:', state['condition'], flush=True)
    if action:
        code = repair(action)
        print('Recovery:', action, 'requested' if code == 0 else 'command failed', flush=True)
        state['last_action'] = {'action': action, 'accepted': code == 0}
        save(state)


if __name__ == '__main__':
    main()
