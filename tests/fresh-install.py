"""Check the bootstrap trust chain without installing packages or starting services."""
import base64
import importlib.util
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("installer", ROOT / "scripts/install.py")
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class FreshInstall(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        for name in ("starnest.tar.gz", "starnest.sha256", "starnest.sig"):
            shutil.copyfile(ROOT / "release" / name, self.folder / name)

    def test_reject_changed_archive(self):
        with (self.folder / "starnest.tar.gz").open("ab") as bundle:
            bundle.write(b"changed")
        with self.assertRaisesRegex(SystemExit, "checksum mismatch"):
            installer.verify(self.folder)

    def test_reject_unexpected_checksum_filename(self):
        (self.folder / "starnest.sha256").write_text(installer.DIGEST + "  another-file\n")
        with self.assertRaisesRegex(SystemExit, "Unexpected release checksum"):
            installer.verify(self.folder)

    @unittest.skipUnless(subprocess.getoutput("openssl version").startswith("OpenSSL 3."),
                         "Debian bootstrap signature verification uses OpenSSL 3")
    def test_signature_and_pinned_public_key(self):
        self.assertEqual(installer.PUBLIC_KEY, (ROOT / "security/release-signing.pub").read_bytes())
        installer.verify(self.folder)
        sig = self.folder / "starnest.sig"
        raw = bytearray(base64.b64decode(sig.read_bytes()))
        raw[0] ^= 1
        sig.write_bytes(base64.b64encode(raw))
        with self.assertRaises(subprocess.CalledProcessError):
            installer.verify(self.folder)

    def test_checkpoint_is_version_specific(self):
        with patch.object(installer, "RECEIPT", self.folder / "install.json"):
            installer.checkpoint("runtime", "192.0.2.10")
            self.assertEqual(installer.current_install()["phase"], "runtime")
            with patch.object(installer, "VERSION", "different"):
                with self.assertRaisesRegex(SystemExit, "another installation"):
                    installer.current_install()

    def test_setup_peer(self):
        self.assertEqual(installer.destination_ip("192.0.2.10"), "192.0.2.10")
        for value in ("UNKNOWN", "::1", "0.0.0.0", "127.0.0.1", "224.0.0.1", "255.255.255.255"):
            with self.subTest(value=value), self.assertRaises(SystemExit):
                installer.destination_ip(value)


if __name__ == "__main__":
    unittest.main()
