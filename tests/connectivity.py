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
                                ('ethernet-unplugged', None), ('online', None), ('bridge-disabled', None)]:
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
            self.assertEqual(monitor.network(), 'gateway-unreachable')
        with patch.object(Path, 'read_text', return_value='1'), patch.object(monitor, 'run', side_effect=lambda *args: (0,'') if args[0]=='ping' else probe(*args)):
            self.assertEqual(monitor.network(), 'dns-unavailable')

    def test_dispatch(self):
        with patch.object(monitor, 'run', return_value=(0, '')) as runner:
            for action in ('renew-network','reset-resolver','start-bridge','restart-bridge'):
                self.assertEqual(monitor.repair(action), 0)
            self.assertEqual([c.args for c in runner.call_args_list], [
                ('networkctl','reconfigure','end0'), ('networkctl','renew','end0'),
                ('resolvectl','flush-caches'), ('resolvectl','reset-server-features'),
                ('systemctl','--no-block','start','homebridge.service'),
                ('systemctl','--no-block','restart','homebridge.service')])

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
