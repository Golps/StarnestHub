"""Exercise outage recovery without changing the host's network or real services."""
import importlib.util
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('monitor', Path(__file__).resolve().parents[1] / 'scripts/check-connectivity.py')
monitor = importlib.util.module_from_spec(spec)
spec.loader.exec_module(monitor)


class Recovery(unittest.TestCase):
    def test_sustained_failures(self):
        for fault, expected in [('no-route', 'renew-network'), ('gateway-unreachable', 'renew-network'),
                                ('dns-unavailable', 'reset-resolver'), ('bridge-inactive', 'start-bridge'),
                                ('bridge-unresponsive', 'restart-bridge'), ('google-unreachable', None),
                                ('link-down', None), ('online', None), ('bridge-disabled', None)]:
            with self.subTest(fault=fault):
                state = {}
                self.assertEqual([monitor.decide(state, fault, [], t) for t in (0, 60, 120, 180)],
                                 [None, None, None, expected])

    def test_auth_outage_and_recovery(self):
        state = {}
        for t in range(0, 180, 60):
            self.assertIsNone(monitor.decide(state, 'online', ['refresh'], t))
        self.assertEqual(monitor.decide(state, 'online', ['refresh'], 180), 'restart-bridge')
        self.assertIsNone(monitor.decide(state, 'online', ['success'], 240))
        self.assertEqual(state['condition'], 'online')
        for t in range(300, 7500, 60):
            monitor.decide(state, 'online', ['refresh'], t)
        self.assertEqual(len(state['bridge_actions']), 2)

    def test_signin_rejection_waits_for_owner(self):
        state = {}
        for t in range(0, 90000, 60):
            events = ['signin'] if t == 0 else []
            self.assertIsNone(monitor.decide(state, 'online', events, t))
        self.assertEqual(state['condition'], 'google-signin-needed')
        self.assertNotIn('bridge_actions', state)
        self.assertIsNone(monitor.decide(state, 'online', ['success'], 90000))
        self.assertEqual(state['condition'], 'online')

    def test_upstream_outage_does_not_restart_bridge(self):
        state = {}
        for t in range(0, 1800, 60):
            self.assertIsNone(monitor.decide(state, 'google-unreachable', ['refresh'], t))
        self.assertIsNone(monitor.decide(state, 'online', ['success'], 1800))

    def test_gateway_and_dns(self):
        def probe(*args):
            if args[0] == 'ip' and 'route' in args:
                return 0, '[{"gateway":"192.0.2.1"}]'
            if args[0] == 'ip':
                return 0, '[{"state":["FAILED"]}]'
            return 1, ''
        with patch.object(Path, 'read_text', return_value='1'), patch.object(monitor, 'run', side_effect=probe):
            self.assertEqual(monitor.network('enp2s0'), 'gateway-unreachable')
        with patch.object(Path, 'read_text', return_value='1'), patch.object(monitor, 'run', side_effect=lambda *args: (0,'') if args[0]=='ping' else probe(*args)):
            self.assertEqual(monitor.network('enp2s0'), 'dns-unavailable')

    def test_stopped_service_during_outage(self):
        with patch.object(monitor, 'run', side_effect=[(0, ''), (3, '')]):
            self.assertEqual(monitor.appliance_condition('google-unreachable'), 'bridge-inactive')
        with patch.object(monitor, 'run', return_value=(0, '')):
            self.assertEqual(monitor.appliance_condition('google-unreachable'), 'google-unreachable')
        with patch.object(monitor, 'run', return_value=(1, '')):
            self.assertEqual(monitor.appliance_condition('no-route'), 'no-route')

    def test_dispatch(self):
        with patch.object(monitor, 'run', return_value=(0, '')) as runner:
            for action in ('renew-network','reset-resolver','start-bridge','restart-bridge'):
                self.assertEqual(monitor.repair(action, 'eth0'), 0)
            self.assertEqual([c.args for c in runner.call_args_list], [
                ('nmcli','-g','GENERAL.CON-UUID','device','show','eth0'),
                ('networkctl','reconfigure','eth0'), ('networkctl','renew','eth0'),
                ('resolvectl','flush-caches'), ('resolvectl','reset-server-features'),
                ('systemctl','--no-block','start','homebridge.service'),
                ('systemctl','--no-block','restart','homebridge.service')])

    def test_setup_uses_route_to_administrator(self):
        with patch.object(monitor, 'run', return_value=(0, '[{"dev":"wlan0","prefsrc":"192.0.2.8"}]')):
            self.assertEqual(monitor.setup_route('192.0.2.9'), ('wlan0', '192.0.2.8'))
        with patch.object(monitor, 'run', side_effect=[(0, '[{"dev":"lo","prefsrc":"192.0.2.8"}]'),
                (0, '[{"ifname":"enp1s0","addr_info":[{"local":"192.0.2.8"}]}]')]):
            self.assertEqual(monitor.setup_route('192.0.2.8'), ('enp1s0', '192.0.2.8'))
        with self.assertRaises(ValueError):
            monitor.setup_route('127.0.0.1')

    def test_upgrade_and_route_loss(self):
        with patch.object(Path, 'read_text', side_effect=FileNotFoundError), patch.object(
                monitor, 'run', return_value=(0, '[{"dev":"wlan0","metric":500},{"dev":"end0","metric":50}]')):
            self.assertEqual(monitor.monitored_interface(None), 'end0')
        with patch.object(Path, 'read_text', side_effect=FileNotFoundError), patch.object(monitor, 'run', return_value=(0,'[]')):
            self.assertEqual(monitor.monitored_interface('end0'), 'end0')
        with patch.object(Path, 'read_text', return_value='wlan0'), patch.object(monitor, 'run', return_value=(0,'[]')):
            self.assertEqual(monitor.monitored_interface(None), 'wlan0')

    def test_networkmanager_uses_active_profile(self):
        profile = '00000000-1111-2222-3333-444444444444'
        with patch.object(monitor, 'run', side_effect=[(0,profile),(0,'')]) as runner:
            self.assertEqual(monitor.repair('renew-network','wlan0'), 0)
            self.assertEqual(runner.call_args.args, ('nmcli','--wait','0','connection','up','uuid',profile,'ifname','wlan0'))

    def test_log_rotation_and_partial_line(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / 'bridge.log'
            failure = b'Token refresh failed using Google account'
            p.write_bytes(failure+b'\n')
            cursor, events = monitor.auth_events(p,None)
            self.assertEqual(events,[])
            with p.open('ab') as stream: stream.write(failure[:8])
            cursor, events = monitor.auth_events(p,cursor)
            self.assertEqual(events,[])
            with p.open('ab') as stream: stream.write(failure[8:]+b'\n')
            cursor, events = monitor.auth_events(p,cursor)
            self.assertEqual(events,['refresh'])
            p.rename(p.with_suffix('.old'))
            p.write_text('Successfully authorised using Google account\n')
            self.assertEqual(monitor.auth_events(p,cursor)[1],['success'])


if __name__ == '__main__':
    unittest.main()
