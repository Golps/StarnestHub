#!/usr/bin/env python3
"""Prepare two integrity-checked npm packages without executing upstream code."""
import argparse
import base64
import gzip
import hashlib
import io
import json
import os
import runpy
from pathlib import Path
import tarfile
import tempfile
import urllib.request

# Raise a package's local revision whenever its prepared contents change, so npm
# replaces the copy that an existing hub already has.
PACKAGES = {
    "homebridge-google-nest-sdm": ("1.1.25", "ipMBmrep/Y+a7ESdHw5kdXBP/5gjvIb2d48nnmx0Z1sbLA8XLGPCI/n1XH1xnpRAY9saP69wSxgT9A0XQmsDbQ==", 2),
    "ffmpeg-for-homebridge": ("2.2.2", "A1bmqv9BTrpGZPCQ0XpWk4gmzheBGEv3eFQDKBKA74hwG/tJdt6JqcF+jlmlp5s/OqRdDrEsyveL2T+GvNf/fA==", 1),
}


def replace_once(data, old, new):
    if data.count(old) != 1:
        raise ValueError("Unexpected plugin source")
    return data.replace(old, new)


def prepare(name, version, integrity, revision, output):
    url = f"https://registry.npmjs.org/{name}/-/{name}-{version}.tgz"
    with urllib.request.urlopen(url, timeout=60) as response:
        data = response.read()
    if hashlib.sha512(data).digest() != base64.b64decode(integrity):
        raise ValueError(f"{name} upstream integrity mismatch")
    with tarfile.open(fileobj=io.BytesIO(data)) as upstream:
        files = {m.name: upstream.extractfile(m).read() for m in upstream if m.isfile()}
    manifest = json.loads(files["package/package.json"])
    if manifest["name"] != name or manifest["version"] != version:
        raise ValueError("Unexpected upstream package identity")
    if name == "ffmpeg-for-homebridge":
        # The upstream binary downloader uses its npm version to select the release.
        manifest["dependencies"]["tar"] = "8.1.7"
    else:
        manifest["version"] = f"{version}-starnest.{revision}"
        deps = manifest["dependencies"]
        del deps["ip"]  # No runtime import in the verified distribution.
        del deps["googleapis"]
        del deps["ffmpeg-for-homebridge"]
        manifest["peerDependencies"] = {"ffmpeg-for-homebridge": "2.2.2"}
        deps.update({"@googleapis/smartdevicemanagement": "12.0.1", "@google-cloud/pubsub": "6.5.0", "werift": "0.29.3"})
        policy = runpy.run_path(str(Path(__file__).with_name("apply-device-access-policy.py")))
        path = "package/dist/sdm/Api.js"
        api = replace_once(policy["api"](files[path]), b'require("googleapis")', b'require("@googleapis/smartdevicemanagement")')
        api = replace_once(api, b"new google.Auth.OAuth2Client(", b"new google.auth.OAuth2(")
        # Reuse the same refreshable OAuth client for SDM and event delivery.
        # Pub/Sub 6 accepts GoogleAuth; the old untyped credentials option is deprecated.
        old = b"""credentials: {
                    // @ts-ignore
                    type: 'authorized_user',
                    // @ts-ignore
                    client_id: config.clientId,
                    // @ts-ignore
                    client_secret: config.clientSecret,
                    // @ts-ignore
                    refresh_token: config.refreshToken
                }"""
        files[path] = replace_once(api, old, b"auth: new google.auth.GoogleAuth({authClient: this.oauth2Client, projectId: config.gcpProjectId || config.projectId})")
        path = "package/dist/Platform.js"
        files[path] = policy["platform"](files[path])
    slug = "ffmpeg" if name == "ffmpeg-for-homebridge" else "sdm"
    shrinkwrap = (Path(__file__).resolve().parents[1] / "runtime" / f"{slug}-npm-shrinkwrap.json").read_bytes()
    locked = json.loads(shrinkwrap)["packages"][""]
    for key in ("name", "version", "dependencies", "peerDependencies"):
        if manifest.get(key) != locked.get(key):
            raise ValueError(f"{name} manifest differs from its reviewed shrinkwrap: {key}")
    files["package/npm-shrinkwrap.json"] = shrinkwrap
    files["package/package.json"] = (json.dumps(manifest, indent=2) + "\n").encode()
    # Stable, versioned paths allow Homebridge's npm prefix to retain its own
    # unrelated plugins and configuration across installs. Keep upstream notices.
    target = output / f"{name}-{version}-starnest.{revision}.tgz"
    with tempfile.NamedTemporaryFile(dir=output, delete=False) as raw:
        temp = Path(raw.name)
        try:
            with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as gz:
                with tarfile.open(fileobj=gz, mode="w") as archive:
                    for path, content in sorted(files.items()):
                        item = tarfile.TarInfo(path)
                        item.size = len(content)
                        archive.addfile(item, io.BytesIO(content))
            raw.flush()
            os.replace(temp, target)
        finally:
            temp.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    for name, (version, integrity, revision) in PACKAGES.items():
        prepare(name, version, integrity, revision, args.output)


if __name__ == "__main__":
    main()
