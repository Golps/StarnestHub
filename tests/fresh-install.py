"""Check the fresh installer without installing packages or starting services."""
import hashlib
import importlib.util
from pathlib import Path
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
        bundle = self.folder / "starnest.tar.gz"
        bundle.write_bytes(b"synthetic release")
        (self.folder / "starnest.sha256").write_text(f"{hashlib.sha256(bundle.read_bytes()).hexdigest()}  {bundle.name}\n")

    def test_damaged_download_is_refused(self):
        self.assertEqual(len(installer.verify(self.folder)), 64)
        with (self.folder / "starnest.tar.gz").open("ab") as bundle:
            bundle.write(b"changed")
        with self.assertRaisesRegex(SystemExit, "damaged"):
            installer.verify(self.folder)

    def test_resume_with_a_newer_release_starts_over(self):
        app = self.folder / "app"
        app.mkdir()
        with patch.object(installer, "RECEIPT", self.folder / "install.json"), patch.object(installer, "APP", app):
            installer.checkpoint("runtime", "first")
            self.assertEqual(installer.current_install("first")["phase"], "runtime")
            self.assertTrue(app.exists())
            self.assertEqual(installer.current_install("second"), {"digest": "second", "phase": "new"})
            self.assertFalse(app.exists())
            installer.checkpoint("complete", "first")
            self.assertEqual(installer.current_install("second")["phase"], "complete")


if __name__ == "__main__":
    unittest.main()
