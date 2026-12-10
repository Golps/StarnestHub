"""Check that private or indirect files cannot enter a release by accident."""
import importlib.util
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

spec = importlib.util.spec_from_file_location("builder", Path(__file__).resolve().parents[1] / "scripts/build-release.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class ReleaseInputs(unittest.TestCase):
    def test_only_regular_listed_inputs(self):
        with TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            (root / "scripts").mkdir()
            manifest = root / "scripts/release-inputs.txt"
            (root / "portal").mkdir()
            (root / "portal/app.js").write_bytes(b"public")
            (root / "portal/.env").write_bytes(b"private fixture")
            manifest.write_text("portal/app.js\n")
            self.assertEqual(dict(builder.inputs(root)), {"portal/app.js": b"public"})
            (root / "alias").symlink_to(root / "portal", target_is_directory=True)
            (root / "portal/link").symlink_to(root / "portal/.env")
            for invalid in ("alias/app.js", "../outside", "portal/link", "missing", "portal/../portal/app.js"):
                with self.subTest(path=invalid), self.assertRaises(ValueError):
                    manifest.write_text(invalid + "\n")
                    list(builder.inputs(root))


if __name__ == "__main__":
    unittest.main()
