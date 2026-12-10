#!/usr/bin/env python3
"""Build a reproducible appliance bundle using only reviewed, named inputs."""
import gzip
import hashlib
import io
import json
from pathlib import Path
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


def main():
    version = json.loads((ROOT / "package.json").read_text())["version"]
    files = dict(inputs(ROOT))
    manifest = {"version": version, "files": {
        name: hashlib.sha256(data).hexdigest() for name, data in files.items()
    }}
    metadata = (json.dumps(manifest, indent=2) + "\n").encode()
    out = ROOT / "release"
    out.mkdir(exist_ok=True)
    target = out / "starnest.tar.gz"
    (out / "starnest.sig").unlink(missing_ok=True)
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
