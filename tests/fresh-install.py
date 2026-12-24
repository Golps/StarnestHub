"""Check the fresh installer without installing packages or starting services."""
import importlib.util
from pathlib import Path
import shutil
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
        for name in ("starnest.tar.gz", "starnest.sha256"):
            shutil.copyfile(ROOT / "release" / name, self.folder / name)

    def test_damaged_download_is_refused(self):
        self.assertEqual(len(installer.verify(self.folder)), 64)
        with (self.folder / "starnest.tar.gz").open("ab") as bundle:
            bundle.write(b"changed")
        with self.assertRaisesRegex(SystemExit, "damaged"):
            installer.verify(self.folder)

    def test_resume_only_the_same_release(self):
        with patch.object(installer, "RECEIPT", self.folder / "install.json"):
            installer.checkpoint("runtime", "192.0.2.10", "first")
            self.assertEqual(installer.current_install("first")["phase"], "runtime")
            with self.assertRaisesRegex(SystemExit, "newer Starnest"):
                installer.current_install("second")
            installer.checkpoint("complete", "192.0.2.10", "first")
            self.assertEqual(installer.current_install("second")["phase"], "complete")

    def test_setup_peer(self):
        self.assertEqual(installer.destination_ip("192.0.2.10"), "192.0.2.10")
        for value in ("UNKNOWN", "::1", "0.0.0.0", "127.0.0.1", "224.0.0.1", "255.255.255.255"):
            with self.subTest(value=value), self.assertRaises(SystemExit):
                installer.destination_ip(value)


if __name__ == "__main__":
    unittest.main()
