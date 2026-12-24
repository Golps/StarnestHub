"""Check which releases the updater accepts and that a failed update is undone."""
import base64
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
        self.key = self.root / "signing.pem"
        subprocess.run(["openssl", "genpkey", "-algorithm", "ed25519", "-out", self.key], check=True)
        subprocess.run(["openssl", "pkey", "-in", self.key, "-pubout", "-out", self.root / "trusted.pub"], check=True)
        paths = {name: self.root / name.lower() for name in ("APP", "BRIDGE", "UNITS", "MAINTENANCE", "PORTAL_STATE")}
        for path in paths.values():
            path.mkdir()
        paths.update(KEY=self.root / "trusted.pub", JOURNAL=paths["MAINTENANCE"] / "update.json",
                     RECOVERY=paths["UNITS"] / "starnest-update-recovery.service", STATUS=self.root / "run/status.json",
                     PORTAL_ENV=self.root / "portal.env")
        for name, value in paths.items():
            self.enterContext(patch.object(updater, name, value))
        (paths["APP"] / "release.json").write_text('{"version": "1.1.0"}')
        (paths["BRIDGE"] / "node_modules").mkdir()
        (paths["BRIDGE"] / "node_modules/plugin.js").write_text("old plugin")
        (paths["UNITS"] / "starnest-portal.service").write_text("old unit")
        paths["PORTAL_ENV"].write_text("STARNEST_SETUP_IP=192.0.2.10\n")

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
        raw = folder / "raw"
        subprocess.run(["openssl", "pkeyutl", "-sign", "-inkey", self.key, "-rawin", "-in", bundle, "-out", raw], check=True)
        (folder / "starnest.sig").write_bytes(base64.b64encode(raw.read_bytes()))
        return folder

    def app_version(self):
        return json.loads((updater.APP / "release.json").read_text())["version"]

    def system(self, *args, **kwargs):
        """Run file operations for real; there are no services to control here."""
        if args[0] != "systemctl":
            return subprocess.run([str(a) for a in args], check=True, **kwargs)

    def test_only_the_trusted_key_is_accepted(self):
        folder = self.release("1.2.0")
        self.assertEqual(updater.verify(folder), folder / "starnest.tar.gz")
        self.key.unlink()
        subprocess.run(["openssl", "genpkey", "-algorithm", "ed25519", "-out", self.key], check=True)
        with self.assertRaisesRegex(updater.Stopped, "not signed"):
            updater.verify(self.release("1.2.0"))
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

    def test_success_leaves_no_recovery_behind(self):
        self.update(lambda lock: None)
        self.assertEqual(self.app_version(), "1.2.0")
        self.assertFalse(updater.JOURNAL.exists() or updater.RECOVERY.exists())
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
