"""Check diagnostic redaction against the pinned public upstream source."""
import importlib.util
import io
from pathlib import Path
import tarfile
import tempfile
import unittest
import urllib.request

spec = importlib.util.spec_from_file_location("sdm_policy", Path(__file__).resolve().parents[1] / "scripts/apply-device-access-policy.py")
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)


class DiagnosticPolicy(unittest.TestCase):
    def test_pinned_source_and_drift_refusal(self):
        url = "https://registry.npmjs.org/homebridge-google-nest-sdm/-/homebridge-google-nest-sdm-1.1.25.tgz"
        with urllib.request.urlopen(url, timeout=60) as response:
            data = response.read()
        with tempfile.TemporaryDirectory() as temp, tarfile.open(fileobj=io.BytesIO(data)) as bundle:
            path = Path(temp) / "Platform.js"
            source = bundle.extractfile("package/dist/Platform.js").read()
            path.write_bytes(source)
            policy.apply(path)
            expected = source.replace(policy.UNSAFE, policy.SAFE)
            self.assertNotEqual(source, expected)
            self.assertEqual(path.read_bytes(), expected)
            policy.apply(path)
            self.assertEqual(path.read_bytes(), expected)
            changed = expected + b"\n// changed"
            path.write_bytes(changed)
            with self.assertRaises(ValueError):
                policy.apply(path)
            self.assertEqual(path.read_bytes(), changed)


if __name__ == "__main__":
    unittest.main()
