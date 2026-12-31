"""Check both reviewed camera policies against the published npm packages."""
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest
import urllib.request

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/apply-camera-patches.py"
spec = importlib.util.spec_from_file_location("patches", SCRIPT)
patches = importlib.util.module_from_spec(spec)
spec.loader.exec_module(patches)


def recording(camera):
    return camera.split("async *handleRecordingStreamRequest(sessionID) {")[1].split("async handleSnapshotRequest")[0]


def published(version, modules):
    name = "homebridge-nest-accfactory"
    url = f"https://registry.npmjs.org/{name}/-/{name}-{version}.tgz"
    with urllib.request.urlopen(url, timeout=60) as response:
        data = response.read()
    with tarfile.open(fileobj=io.BytesIO(data)) as bundle:
        manifest = bundle.extractfile("package/package.json").read()
        package = json.loads(manifest)
        if (package["name"], package["version"]) != (name, version):
            raise ValueError("Unexpected package identity")
        return manifest, {key: bundle.extractfile("package/" + relative).read().decode()
                          for key, (relative, _) in modules.items()}


class CameraPatches(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.manifest, cls.originals = published(patches.VERSION, patches.MODULES)

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root, self.backup = Path(temp.name) / "plugin", Path(temp.name) / "originals"
        (self.root / "dist/plugins/camera").mkdir(parents=True)
        (self.root / "package.json").write_bytes(self.manifest)
        for name, source in self.originals.items():
            self.path(name).write_text(source)

    def path(self, name):
        return self.root / patches.MODULES[name][0]

    def files(self):
        return {str(p): p.read_bytes() for p in self.root.rglob("*") if p.is_file()}

    def apply(self, *options):
        return subprocess.run([sys.executable, "-B", SCRIPT, "--root", self.root, "--backup", self.backup, *options],
                              capture_output=True, text=True)

    def check(self, *options):
        result = self.apply(*options)
        self.assertEqual(result.returncode, 0, result.stderr)
        for path in self.root.rglob("*.*js"):
            subprocess.run(["node", "--check", path], check=True, capture_output=True)
        # HomeKit Secure Video must keep the upstream recording pipeline.
        self.assertEqual(recording(self.path("camera").read_text()), recording(self.originals["camera"]))
        return self.files()

    def test_patches_apply_once_and_keep_the_originals(self):
        first = self.check()
        self.assertEqual(self.check(), first)
        camera, floodlight, system = (self.path(name).read_text() for name in ("camera", "floodlight", "system"))
        for required in ("new this.hap.DoorbellController", "new this.hap.CameraController",
                         "setHiddenService(this.deviceData?.starnestExposeMotion !== true)"):
            self.assertIn(required, camera)
        self.assertIn("this.removeService(this.lightService)", floodlight)
        self.assertIn("starnestSnapshots.get(", system)
        self.assertNotIn("CameraMedia", camera)
        # Sound stays encoded until an output uses it.
        self.assertNotIn("Decoder", self.path("webrtc").read_text())
        self.assertIn("outputAudio.write(pcmFor(output, audio))", self.path("streamer").read_text())
        self.assertTrue((self.root / "dist/starnest-camera-audio.mjs").exists())
        for name, source in self.originals.items():
            self.assertEqual((self.backup / patches.VERSION / f"{name}.js").read_text(), source)

    def test_originals_of_an_earlier_release_are_kept_and_not_used(self):
        # Through 1.2.8, those of 0.4.4 were saved directly in the backup directory.
        self.backup.mkdir()
        earlier = self.backup / "system.js"
        earlier.write_text("the 0.4.4 source")
        self.check("--media")
        self.assertEqual(earlier.read_text(), "the 0.4.4 source")
        self.assertEqual((self.backup / patches.VERSION / "system.js").read_text(), self.originals["system"])

    def test_recording_can_be_added_and_stays(self):
        self.check()
        with_media = self.check("--media")
        self.assertIn("new CameraMedia(this)", self.path("camera").read_text())
        self.assertEqual(self.check(), with_media)

    def test_upgrade_legacy_media_and_refuse_unreviewed_streamer(self):
        expected = self.check("--media")
        self.path("camera").write_text(patches.versions("camera", self.originals["camera"])[3])
        self.path("streamer").write_text(self.originals["streamer"] + "\n// unknown\n")
        before = self.files()
        self.assertNotEqual(self.apply().returncode, 0)
        self.assertEqual(self.files(), before)
        self.path("streamer").write_text(self.originals["streamer"])
        self.assertEqual(self.check(), expected)

    def test_beta_and_rollback_share_the_backup_root_safely(self):
        baseline = self.check("--media")
        manifest, beta = published("1.0.0-beta.27", patches.BETA_MODULES)
        (self.root / "package.json").write_bytes(manifest)
        # A new version label on unchanged 0.4.6 modules is never enough.
        before = self.files()
        self.assertNotEqual(self.apply("--media").returncode, 0)
        self.assertEqual(self.files(), before)
        self.assertFalse((self.backup / patches.BETA_VERSION / "streamer.js").exists())
        self.path("streamer").unlink()  # The beta has a different Streamer layout.
        (self.root / "dist/camera").mkdir()
        for name, source in beta.items():
            (self.root / patches.BETA_MODULES[name][0]).write_text(source)
        streamer = self.root / "dist/camera/streamer.js"
        streamer.write_text(self.originals["streamer"])
        before = self.files()
        self.assertNotEqual(self.apply("--media").returncode, 0)
        self.assertEqual(self.files(), before)
        self.assertFalse((self.backup / patches.BETA_VERSION / "streamer.js").exists())
        streamer.write_text(beta["streamer"])
        result = self.apply("--media")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("new CameraMedia(this)", self.path("camera").read_text())
        for name, source in beta.items():
            self.assertEqual((self.backup / patches.BETA_VERSION / f"{name}.js").read_text(), source)
        self.assertNotEqual(streamer.read_text(), beta["streamer"])
        self.assertNotEqual(beta["streamer"], self.originals["streamer"])
        streamer.unlink()
        for name, source in self.originals.items():
            self.assertEqual((self.backup / patches.VERSION / f"{name}.js").read_text(), source)
            self.path(name).write_text(source)
        (self.root / "package.json").write_bytes(self.manifest)
        self.assertEqual(self.check("--media"), baseline)

    def test_every_earlier_state_and_a_reinstalled_plugin_are_accepted(self):
        final = self.check("--media")
        for name, source in self.originals.items():
            for state in patches.versions(name, source):
                self.path(name).write_text(state)
                self.assertEqual(self.check("--media"), final)

    def test_unknown_changes_stop_everything(self):
        self.check()
        changed = self.path("system")
        changed.write_text(changed.read_text() + "\n// unknown change\n")
        before = self.files()
        result = self.apply("--media")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("dist/system.js has unknown changes", result.stderr)
        self.assertEqual(self.files(), before)
        for name in patches.MODULES:
            with self.assertRaises(ValueError):
                patches.versions(name, "unrecognized source")


if __name__ == "__main__":
    unittest.main()
