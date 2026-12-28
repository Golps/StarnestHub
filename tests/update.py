"""Check which releases the updater accepts and that a failed update is undone."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("update", Path(__file__).resolve().parents[1] / "scripts/update.py")
updater = importlib.util.module_from_spec(spec)
spec.loader.exec_module(updater)


class Update(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        paths = {name: self.root / name.lower() for name in ("APP", "BRIDGE", "UNITS", "MAINTENANCE", "PORTAL_STATE")}
        for path in paths.values():
            path.mkdir()
        paths.update(JOURNAL=paths["MAINTENANCE"] / "update.json",
                     RECOVERY=paths["UNITS"] / "starnest-update-recovery.service", STATUS=self.root / "run/status.json")
        for name, value in paths.items():
            self.enterContext(patch.object(updater, name, value))
        (paths["APP"] / "release.json").write_text('{"version": "1.1.0"}')
        (paths["BRIDGE"] / "node_modules").mkdir()
        (paths["BRIDGE"] / "node_modules/plugin.js").write_text("old plugin")
        (paths["UNITS"] / "starnest-portal.service").write_text("old unit")

    def release(self, version, extra=(), listed=None):
        files = {"scripts/check-platform.py": b"", "portal/server.mjs": b"new"}
        manifest = {"version": version, "files": listed or {n: hashlib.sha256(d).hexdigest() for n, d in files.items()}}
        folder = Path(tempfile.mkdtemp(dir=self.root))
        bundle = folder / "starnest.tar.gz"
        with tarfile.open(bundle, "w:gz") as archive:
            for name, data in {**files, "release.json": json.dumps(manifest).encode()}.items():
                item = tarfile.TarInfo(name)
                item.size = len(data)
                archive.addfile(item, io.BytesIO(data))
            for item in extra:
                archive.addfile(item)
        (folder / "starnest.sha256").write_text(hashlib.sha256(bundle.read_bytes()).hexdigest() + "  starnest.tar.gz\n")
        return folder

    def app_version(self):
        return json.loads((updater.APP / "release.json").read_text())["version"]

    def system(self, *args, **kwargs):
        """Run file operations for real; there are no services to control here."""
        if args[0] != "systemctl":
            return subprocess.run([str(a) for a in args], check=True, **kwargs)

    def test_damaged_download_is_refused(self):
        folder = self.release("1.2.0")
        self.assertEqual(updater.verify(folder), folder / "starnest.tar.gz")
        with (folder / "starnest.tar.gz").open("ab") as bundle:
            bundle.write(b"changed")
        with self.assertRaisesRegex(updater.Stopped, "checksum"):
            updater.verify(folder)

    def test_archive_must_match_its_manifest(self):
        link = tarfile.TarInfo("portal/link")
        link.type, link.linkname = tarfile.SYMTYPE, "/etc/passwd"
        for name, folder in {
                "link": self.release("1.2.0", [link]),
                "outside": self.release("1.2.0", [tarfile.TarInfo("../outside")]),
                "unlisted": self.release("1.2.0", [tarfile.TarInfo("extra.sh")]),
                "changed": self.release("1.2.0", listed={"portal/server.mjs": "0" * 64})}.items():
            with self.subTest(name), self.assertRaises(updater.Stopped):
                updater.unpack(folder / "starnest.tar.gz", self.root / name)
            self.assertFalse((self.root / name).exists())

    def test_older_and_equal_releases_are_refused(self):
        self.assertLess(updater.number("1.9.0"), updater.number("1.10.0"))
        for version in ("1.0.9", "1.1.0"):
            with self.subTest(version), patch.object(updater, "run", self.system):
                with self.assertRaisesRegex(updater.Stopped, "not newer"):
                    updater.update(self.release(version), None)
        self.assertEqual(self.app_version(), "1.1.0")

    def update(self, install):
        with patch.object(updater, "run", self.system), patch.object(updater, "install", install), \
                patch.object(updater, "ready"), patch.object(updater, "NEEDED_SPACE", 0):
            updater.update(self.release("1.2.0"), None)

    def write_portal_config(self, marker):
        """Run the installer's actual configuration step on the disposable hub."""
        config = updater.BRIDGE / "config.json"
        installer = Path(updater.__file__).with_name("install-portal.sh").read_text()
        script = installer.split("<<'PYCONFIG'\n", 1)[1].split("\nPYCONFIG", 1)[0]
        script = script.replace("'/var/lib/homebridge/config.json'", repr(str(config)))
        subprocess.run([updater.sys.executable, "-c", script, str(marker)], cwd=self.root, check=True)

    def test_successful_update_preserves_owner_portal_settings(self):
        config = updater.BRIDGE / "config.json"
        original = {
            "bridge": {"name": "Kitchen bridge", "username": "02:00:00:00:00:11", "pin": "123-45-678"},
            "platforms": [{"platform": "config", "host": "0.0.0.0", "sessionTimeout": 1200},
                          {"platform": "NestAccfactory", "device": {"show_motion": True}}],
        }
        config.write_text(json.dumps(original))
        config.chmod(0o640)
        self.update(lambda _lock: self.write_portal_config(self.root / "no-first-install-marker"))
        original["platforms"][0]["host"] = "127.0.0.1"
        self.assertEqual(json.loads(config.read_bytes()), original)
        self.assertEqual(config.stat().st_mode & 0o777, 0o600)

    def test_reinstall_preserves_absent_optional_defaults(self):
        config = updater.BRIDGE / "config.json"
        original = {"bridge": {"username": "02:00:00:00:00:11"},
                    "platforms": [{"platform": "config"}]}
        config.write_text(json.dumps(original))
        self.write_portal_config(self.root / "no-first-install-marker")
        original["platforms"][0]["host"] = "127.0.0.1"
        self.assertEqual(json.loads(config.read_bytes()), original)

    def test_first_install_keeps_starnest_defaults(self):
        config = updater.BRIDGE / "config.json"
        original = {"bridge": {"name": "Homebridge", "username": "02:00:00:00:00:11", "pin": "123-45-678"},
                    "platforms": [{"platform": "config", "host": "0.0.0.0"}]}
        marker = self.root / "starnest-first-install.conf"
        marker.write_text("[Service]\nPrivateNetwork=yes\n")
        config.write_text(json.dumps(original))
        self.write_portal_config(marker)
        original["bridge"]["name"] = "Starnest"
        original["platforms"][0].update(host="127.0.0.1", sessionTimeout=2592000)
        self.assertEqual(json.loads(config.read_bytes()), original)

    def test_only_an_already_private_configuration_skips_the_rewrite(self):
        config = updater.BRIDGE / "config.json"
        marker = self.root / "no-first-install-marker"
        original = b'{"bridge":{"name":"Owner bridge"},"platforms":[{"platform":"config","host":"127.0.0.1"}]}'
        config.write_bytes(original)
        config.chmod(0o640)
        self.write_portal_config(marker)
        self.assertEqual(config.stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(config.read_bytes()), json.loads(original))
        config.write_bytes(original)  # Preserve the owner's formatting on a normal upgrade.
        inode = config.stat().st_ino
        self.write_portal_config(marker)
        self.assertEqual(config.stat().st_ino, inode)
        self.assertEqual(config.read_bytes(), original)

    def test_success_leaves_no_recovery_behind(self):
        (self.root / ".starnest-interrupted/app").mkdir(parents=True)
        self.update(lambda lock: None)
        self.assertEqual(self.app_version(), "1.2.0")
        self.assertFalse(updater.JOURNAL.exists() or updater.RECOVERY.exists())
        self.assertEqual(list(self.root.glob(".starnest-*")), [])
        self.assertTrue((updater.MAINTENANCE / "before-update-1.2.0/app/release.json").is_file())

    def break_install(self, _lock):
        plugin = updater.BRIDGE / "node_modules/plugin.js"
        plugin.unlink()  # npm replaces files instead of writing into them.
        plugin.write_text("new plugin")
        (updater.UNITS / "starnest-portal.service").write_text("new unit")
        (updater.UNITS / "starnest-added.service").write_text("new unit")
        raise OSError("synthetic failure")

    def assert_previous(self):
        self.assertEqual(self.app_version(), "1.1.0")
        self.assertEqual((updater.BRIDGE / "node_modules/plugin.js").read_text(), "old plugin")
        self.assertEqual([(u.name, u.read_text()) for u in updater.UNITS.iterdir()], [("starnest-portal.service", "old unit")])
        self.assertFalse(updater.JOURNAL.exists())

    def test_failure_restores_the_previous_version(self):
        with self.assertRaisesRegex(updater.Stopped, "1.1.0 is running again"):
            self.update(self.break_install)
        self.assert_previous()

    def test_failed_update_preserves_owner_config_and_new_pairing_data(self):
        config = updater.BRIDGE / "config.json"
        pairing = updater.BRIDGE / "persist/AccessoryInfo.020000000011.json"
        pairing.parent.mkdir()
        original = {"bridge": {"name": "Custom bridge", "username": "02:00:00:00:00:11", "pin": "123-45-678"},
                    "platforms": [{"platform": "config", "host": "127.0.0.1", "sessionTimeout": 1200},
                                  {"platform": "NestAccfactory", "device": {"show_motion": True}}]}
        config.write_text(json.dumps(original))
        pairing.write_text('{"pairedClients":["synthetic-original"]}')

        def fail_after_portal(lock):
            self.write_portal_config(self.root / "no-first-install-marker")
            pairing.write_text('{"pairedClients":["synthetic-original","synthetic-new"]}')
            self.break_install(lock)

        with self.assertRaisesRegex(updater.Stopped, "1.1.0 is running again"):
            self.update(fail_after_portal)
        self.assert_previous()
        self.assertEqual(json.loads(config.read_bytes()), original)
        self.assertEqual(json.loads(pairing.read_bytes())["pairedClients"], ["synthetic-original", "synthetic-new"])

    def test_power_cut_is_recovered(self):
        def cut(lock):
            try:
                self.break_install(lock)
            except OSError:
                raise KeyboardInterrupt from None  # Nothing after this point runs.
        with self.assertRaises(KeyboardInterrupt):
            self.update(cut)
        self.assertTrue(updater.RECOVERY.exists())
        with patch.object(updater, "run", self.system):
            updater.recover()
        self.assert_previous()


if __name__ == "__main__":
    unittest.main()
