"""Exercise package selection without touching the host OS."""
import importlib.util
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('preflight', ROOT / 'scripts/check-platform.py')
preflight = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preflight)


class Platforms(unittest.TestCase):
    def test_native_and_mixed_bitness(self):
        assets = json.loads((ROOT / 'runtime/media-dependency.json').read_text())['assets']
        for architecture, machine, expected in (
                ('armhf', 'armv7l', 'linux_armv7'), ('armhf', 'armv8l', 'linux_armv7'),
                ('armhf', 'aarch64', 'linux_armv7'), ('arm64', 'aarch64', 'linux_arm64'),
                ('amd64', 'x86_64', 'linux_amd64')):
            with self.subTest(architecture=architecture, machine=machine):
                target = preflight.media_target(architecture, machine)
                self.assertEqual(target, expected)
                self.assertTrue(assets[target]['file'].endswith(expected + '.tar.gz'))
                self.assertRegex(assets[target]['sha256'], '^[0-9a-f]{64}$')

    def test_incompatible_hosts(self):
        for arch, cpu in [('armhf', 'armv6l'), ('armel', 'armv7l'), ('i386', 'x86_64'),
                          ('arm64', 'armv7l'), ('amd64', 'aarch64'), ('riscv64', 'riscv64')]:
            with self.subTest(arch=arch, cpu=cpu), self.assertRaises(ValueError):
                preflight.media_target(arch, cpu)


if __name__ == '__main__':
    unittest.main()
