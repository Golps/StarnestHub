"""Check which releases the updater accepts and that a failed update is undone."""
import errno
import hashlib
import importlib.util
import io
import json
import os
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

    def configure_discovery(self, limit=None):
        # Exercise just the Python settings step. A file-size limit forces a
        # real short write without filling a disk or touching system services.
        installer = Path(updater.__file__).with_name("install-video-security.sh").read_text()
        script = installer.split("<<'PY'\n", 1)[1].split("\nPY\n", 1)[0]
        for source, target in (("/etc/avahi/avahi-daemon.conf", self.root / "avahi-daemon.conf"),
                               ("/etc/starnest/portal.env", self.root / "portal.env"),
                               ("/var/lib/starnest-maintenance/avahi-daemon.conf", updater.MAINTENANCE / "avahi-daemon.conf")):
            self.assertIn(source, script)
            script = script.replace(source, str(target))
        if limit:
            script = ("import resource, signal\nsignal.signal(signal.SIGXFSZ, signal.SIG_IGN)\n"
                      f"resource.setrlimit(resource.RLIMIT_FSIZE, ({limit}, {limit}))\n" + script)
        return subprocess.run([updater.sys.executable, "-IB", "-c", script], cwd=self.root, check=True, capture_output=True)

    def test_short_discovery_writes_preserve_settings_and_first_backup(self):
        avahi, env = self.root / "avahi-daemon.conf", self.root / "portal.env"
        backup = updater.MAINTENANCE / avahi.name
        for target in (backup, avahi, env):
            with self.subTest(target=target):
                avahi.write_text("[server]\nallow-interfaces=eth0\n" + ("[extra]\nnote=" + "x" * 1024 if target != env else ""))
                env.write_text("STARNEST_HOSTS=localhost\nCUSTOM=" + "x" * 1024 + "\n")
                backup.unlink(missing_ok=True)
                if target != backup:
                    backup.write_bytes(b"original configuration")
                original = {p: p.read_bytes() for p in (avahi, env, backup) if p.exists()}

                def install(_lock):
                    with self.assertRaises(subprocess.CalledProcessError) as failure:
                        self.configure_discovery(limit=512)
                    self.assertIn(f"Errno {errno.EFBIG}".encode(), failure.exception.stderr)
                    raise OSError(errno.EFBIG, "short write") from failure.exception

                with self.assertRaisesRegex(updater.Stopped, "1.1.0 is running again"):
                    self.update(install)
                self.assert_previous()
                self.assertEqual({p: p.read_bytes() for p in (avahi, env, backup) if p.exists()}, original)
                self.assertEqual(list(self.root.rglob(".starnest-config-*")), [])

    def test_discovery_retry_preserves_first_backup_and_custom_values(self):
        avahi, env = self.root / "avahi-daemon.conf", self.root / "portal.env"
        backup = updater.MAINTENANCE / avahi.name
        original = b"[server]\nallow-interfaces=eth0\n"
        avahi.write_bytes(original)
        env.write_text("STARNEST_HOSTS=localhost\nCUSTOM=example\n")
        for _ in range(2):
            self.configure_discovery()
            self.assertEqual(backup.read_bytes(), original)
            self.assertIn("allow-interfaces=eth0", avahi.read_text())
            self.assertIn("host-name=starnest", avahi.read_text())
            self.assertIn("disallow-other-stacks=no", avahi.read_text())
            self.assertEqual(env.read_text(), "STARNEST_HOSTS=localhost,starnest.local\nCUSTOM=example\n"
                                              "STARNEST_PASSKEY_RPID=starnest.local\n")
            for path, mode in ((backup, 0o600), (avahi, 0o644), (env, 0o600)):
                self.assertEqual(path.stat().st_mode & 0o777, mode)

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

    def test_media_installer_restarts_and_waits_for_local_status(self):
        # Only the service block may run. Reject unexpected commands, clear the
        # environment and PATH, and replace services, HTTP and time with fakes.
        script = Path(updater.__file__).with_name("install-media.sh").read_text()
        block = script[script.index("systemctl daemon-reload\n"):]
        for line in block.splitlines():
            if line.startswith("#"):
                continue
            self.assertRegex(line.strip(), r"""^(systemctl [a-z -]+|for unit in [a-z -]+; do|done|sleep 1|"""
                             r"""systemctl is-active --quiet "\$unit" \|\| \{ echo "[a-zA-Z :$]+" >&2; exit 1; \}|"""
                             r"""deadline=\$\(\(SECONDS \+ 180\)\)|until curl [a-z0-9 .:/_'*-]+ >/dev/null; do|"""
                             r"""\(\( SECONDS < deadline \)\) \|\| \{ echo '[a-zA-Z .]+' >&2; exit 1; \})$""")
        mocks = r"""
set -euo pipefail
media=$1
mode=$2
SECONDS=0
systemctl() {
  echo "$*"
  case "$*" in
    'daemon-reload'|'enable starnest-media'|'is-active --quiet homebridge'|'is-active --quiet starnest-portal') ;;
    'restart homebridge starnest-portal starnest-media') media=new ;;
    'is-active --quiet starnest-media') [[ $mode != inactive && $media != absent ]] ;;
    *) exit 90 ;;
  esac
}
sleep() { SECONDS=$((SECONDS + $1)); }
curl() {
  [[ $* == '--noproxy * --silent --fail --max-time 3 --unix-socket /run/starnest-media/control.sock http://localhost/status' ]] || exit 91
  [[ $media == new ]] || exit 92
  [[ $mode != timeout && $SECONDS -ge 45 ]] || return 7
  echo '{"engine":{"running":false}}'
}
"""
        for initial, mode in (("old", "idle"), ("absent", "idle"), ("old", "timeout"), ("old", "inactive")):
            with self.subTest(initial=initial, mode=mode):
                result = subprocess.run(["/bin/bash", "--noprofile", "--norc", "-c",
                                         mocks + block + '\necho "ready $SECONDS"', "test", initial, mode],
                                        env={"PATH": ""}, cwd=self.root, capture_output=True, text=True, timeout=5)
                self.assertEqual(result.returncode, 0 if mode == "idle" else 1, result.stderr)
                self.assertIn("enable starnest-media\nrestart homebridge starnest-portal starnest-media", result.stdout)
                if mode == "idle":
                    self.assertGreaterEqual(int(result.stdout.split("ready ")[1]), 45)
                    self.assertNotIn("engine", result.stdout)
                elif mode == "inactive":
                    self.assertIn("inactive: starnest-media", result.stderr)
                else:
                    self.assertIn("did not answer", result.stderr)

    def test_ready_rechecks_optional_media_after_portal_startup(self):
        media = updater.UNITS / "starnest-media.service"
        for installed, active in ((False, False), (True, True), (True, False)):
            events = []

            def service(*args):
                self.assertEqual(args[:3], ("systemctl", "is-active", "--quiet"))
                events.append(args[-1])
                if args[-1] == "starnest-media" and not active:
                    raise subprocess.CalledProcessError(3, args)

            def bootstrap(args, **kwargs):
                self.assertEqual(args[-1], "https://starnest.local/api/bootstrap")
                events.append("portal ready")
                return subprocess.CompletedProcess(args, 0, b'{"setup":false}')

            if installed:
                media.touch()
            with self.subTest(installed=installed, active=active), patch.object(updater, "run", service), \
                    patch.object(updater.subprocess, "run", bootstrap):
                if installed and not active:
                    with self.assertRaises(subprocess.CalledProcessError):
                        updater.ready()
                else:
                    updater.ready()
                expected = [*updater.SERVICES, "portal ready"]
                if installed:
                    expected.append("starnest-media")
                self.assertEqual(events, expected)

    def test_progress_names_each_step(self):
        def steps(install):
            seen = []

            def report(state, message, version=None, step=None):
                seen.append((state, step, version))
            with patch.object(updater, "report", report):
                try:
                    self.update(install)
                except updater.Stopped:
                    pass
            return seen

        self.assertEqual(steps(self.break_install), [("working", "install", "1.2.0"), ("working", "restore", "1.1.0")])
        real = updater.install
        with (self.root / "lock").open("w") as lock, patch.object(self, "system", lambda *args, **kwargs: (
                None if args[0] == "bash" else Update.system(self, *args, **kwargs))):
            self.assertEqual(steps(lambda _: real(lock)), [
                ("working", "install", "1.2.0"), ("working", "restart", "1.2.0"), ("done", None, "1.2.0")])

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

    def interrupt_install(self):
        def cut(lock):
            try:
                self.break_install(lock)
            except OSError:
                raise KeyboardInterrupt from None  # Nothing after this point runs.
        with self.assertRaises(KeyboardInterrupt):
            self.update(cut)
        self.assertTrue(updater.RECOVERY.exists())

    def test_power_cut_is_recovered(self):
        self.interrupt_install()
        with patch.object(updater, "run", self.system):
            updater.recover()
        self.assert_previous()

    def test_rollback_across_filesystems_preserves_metadata_and_pairing(self):
        modules = updater.BRIDGE / "node_modules"
        plugin = modules / "plugin.js"
        plugin.chmod(0o750)
        original = plugin.stat()
        (modules / "alias").symlink_to("plugin.js")
        persist = updater.BRIDGE / "persist"
        persist.mkdir()
        pairing = persist / "fixture"
        pairing.write_bytes(b"paired")
        stat, rename = Path.stat, Path.rename

        # Give /var/lib/starnest-maintenance a separate device. File copies
        # are real, but any direct rename across that boundary must fail.
        def split_stat(path, *args, **kwargs):
            info = stat(path, *args, **kwargs)
            if path.is_relative_to(updater.MAINTENANCE):
                return os.stat_result((*info[:2], info.st_dev + 1, *info[3:]))
            return info

        def split_rename(path, target):
            if path.parent.stat().st_dev != target.parent.stat().st_dev:
                raise OSError(errno.EXDEV, "cross-device rename")
            return rename(path, target)

        with patch.object(Path, "stat", split_stat), patch.object(Path, "rename", split_rename):
            with self.assertRaisesRegex(updater.Stopped, "1.1.0 is running again"):
                self.update(self.break_install)
        self.assert_previous()
        self.assertEqual((modules / "alias").readlink(), Path("plugin.js"))
        restored = plugin.stat()
        self.assertEqual((restored.st_mode, restored.st_uid, restored.st_gid),
                         (original.st_mode, original.st_uid, original.st_gid))
        snapshot = updater.MAINTENANCE / "before-update-1.2.0/bridge/node_modules/plugin.js"
        self.assertFalse(plugin.samefile(snapshot))
        self.assertEqual(pairing.read_bytes(), b"paired")
        self.assertEqual(list(updater.BRIDGE.glob(".starnest-rollback-*")), [])
        self.assertEqual(list(updater.APP.parent.glob(".starnest-rollback-*")), [])

    def test_failed_staging_leaves_live_tree_and_snapshot_for_retry(self):
        self.interrupt_install()
        snapshot = Path(json.loads(updater.JOURNAL.read_text())["snapshot"])
        copy_tree = updater.copy_tree

        def full_disk(source, target):
            if source.name != "node_modules":
                return copy_tree(source, target)
            target.mkdir()
            (target / "partial").touch()
            raise OSError(errno.ENOSPC, "disk full")

        with patch.object(updater, "run", self.system):
            with patch.object(updater, "copy_tree", full_disk), self.assertRaisesRegex(OSError, "disk full"):
                updater.recover()
            self.assertEqual(self.app_version(), "1.2.0")
            self.assertEqual((updater.BRIDGE / "node_modules/plugin.js").read_text(), "new plugin")
            self.assertTrue((snapshot / "app/release.json").is_file())
            self.assertTrue(updater.JOURNAL.is_file())
            updater.recover()
        self.assert_previous()

    def test_recovery_can_retry_a_failed_and_an_interrupted_swap(self):
        self.interrupt_install()
        modules = updater.BRIDGE / "node_modules"
        rename = Path.rename

        def interrupt(path, target):
            if target == modules and path.name == "ready":
                raise failure
            return rename(path, target)

        with patch.object(updater, "run", self.system):
            for failure in (OSError("rename failed"), KeyboardInterrupt()):
                with patch.object(Path, "rename", interrupt), self.assertRaises(type(failure)):
                    updater.recover()
                self.assertTrue(updater.JOURNAL.is_file())
                if isinstance(failure, OSError):
                    self.assertEqual((modules / "plugin.js").read_text(), "new plugin")
                else:
                    self.assertFalse(modules.exists())
            updater.recover()
        self.assert_previous()


if __name__ == "__main__":
    unittest.main()
