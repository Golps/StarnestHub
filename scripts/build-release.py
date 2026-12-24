#!/usr/bin/env python3
"""Build a reproducible appliance bundle using only reviewed, named inputs."""
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import tarfile

ROOT = Path(__file__).resolve().parents[1]


def inputs(root):
    names = (root / "scripts/release-inputs.txt").read_text().splitlines()
    if not names or names != sorted(set(names)):
        raise ValueError("Release inputs must be unique and sorted")
    for name in names:
        path = root / name
        if (not name or Path(name).is_absolute() or Path(name).as_posix() != name
                or ".." in Path(name).parts or path.resolve() != path or not path.is_file()):
            raise ValueError(f"Invalid release input: {name}")
        yield name, path.read_bytes()


def add(archive, name, data):
    item = tarfile.TarInfo(name)
    item.size = len(data)
    item.mode = 0o755 if name.endswith(".sh") else 0o644
    archive.addfile(item, io.BytesIO(data))


def set_version(version):
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise SystemExit("Use a version such as 1.2.0.")
    for path in (ROOT / "package.json", ROOT / "portal/package.json"):
        text, count = re.subn(r'("version": ")[^"]+', rf"\g<1>{version}", path.read_text(), count=1)
        if not count:
            raise SystemExit(f"No version found in {path}")
        path.write_text(text)


def check():
    """Confirm that release/ was built from this source, whatever compressed it."""
    bundle = (ROOT / "release/starnest.tar.gz").read_bytes()
    with tarfile.open(fileobj=io.BytesIO(bundle)) as archive:
        packed = {item.name: archive.extractfile(item).read() for item in archive if item.isfile()}
    metadata = packed.pop("release.json")
    versions = {json.loads((ROOT / name).read_text())["version"] for name in ("package.json", "portal/package.json")}
    if (packed != dict(inputs(ROOT)) or metadata != (ROOT / "release/release.json").read_bytes()
            or versions != {json.loads(metadata)["version"]}
            or (ROOT / "release/starnest.sha256").read_text() != f"{hashlib.sha256(bundle).hexdigest()}  starnest.tar.gz\n"):
        raise SystemExit("release/ does not match the source. Run npm run build.")
    print("release/ matches the source.")


def main():
    if sys.argv[1:] == ["--check"]:
        return check()
    if sys.argv[1:]:
        set_version(sys.argv[1])
    version = json.loads((ROOT / "package.json").read_text())["version"]
    files = dict(inputs(ROOT))
    manifest = {"version": version, "files": {
        name: hashlib.sha256(data).hexdigest() for name, data in files.items()
    }}
    metadata = (json.dumps(manifest, indent=2) + "\n").encode()
    out = ROOT / "release"
    out.mkdir(exist_ok=True)
    target = out / "starnest.tar.gz"
    with target.open("wb") as raw, gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as gz:
        with tarfile.open(fileobj=gz, mode="w") as archive:
            for name, data in files.items():
                add(archive, name, data)
            add(archive, "release.json", metadata)
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    (out / "starnest.sha256").write_text(f"{digest}  starnest.tar.gz\n")
    (out / "release.json").write_bytes(metadata)
    print(f"Starnest {version}: packaged {len(files)} production files.")


if __name__ == "__main__":
    main()
