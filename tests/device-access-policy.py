"""Check the reviewed plugin edits against the pinned public upstream source."""
import importlib.util
import io
from pathlib import Path
import tarfile
import unittest
import urllib.request

spec = importlib.util.spec_from_file_location("sdm_policy", Path(__file__).resolve().parents[1] / "scripts/apply-device-access-policy.py")
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)


class PluginPolicy(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        url = "https://registry.npmjs.org/homebridge-google-nest-sdm/-/homebridge-google-nest-sdm-1.1.25.tgz"
        with urllib.request.urlopen(url, timeout=60) as response:
            data = response.read()
        with tarfile.open(fileobj=io.BytesIO(data)) as bundle:
            cls.platform = bundle.extractfile("package/dist/Platform.js").read()
            cls.api = bundle.extractfile("package/dist/sdm/Api.js").read()

    def test_configuration_is_never_logged(self):
        updated = policy.platform(self.platform)
        self.assertIn(b"JSON.stringify(this.config)", self.platform)
        self.assertNotIn(b"JSON.stringify(this.config)", updated)

    def test_discovery_and_events_recover(self):
        self.assertIn(b"setTimeout(() => void this.discoverDevices()", policy.platform(self.platform))
        updated = policy.api(self.api)
        self.assertIn(b"void this.resumeEvents();", updated)
        # Raw client errors can carry request headers.
        self.assertNotIn(b'", error);', updated)

    def test_drift_refusal(self):
        for change, source in ((policy.platform, self.platform), (policy.api, self.api)):
            for unexpected in (source + b"\n// changed", change(source)):
                with self.assertRaises(ValueError):
                    change(unexpected)


if __name__ == "__main__":
    unittest.main()
