"""Compare a newly published Accfactory version with the reviewed one. Nothing is installed or run.

Usage: python3 -I tests/compatibility/scout.py VERSION
Exit code 1 means that a Starnest edit no longer fits. A fit still needs a review of the listed files.
"""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import re
import sys
import tarfile
import urllib.request

NAME = 'homebridge-nest-accfactory'
spec = importlib.util.spec_from_file_location('patches', Path(__file__).resolve().parents[2]/'scripts/apply-camera-patches.py')
patches = importlib.util.module_from_spec(spec)
spec.loader.exec_module(patches)


def published(version):
    with urllib.request.urlopen(f'https://registry.npmjs.org/{NAME}/-/{NAME}-{version}.tgz', timeout=60) as response:
        data = response.read()
    with tarfile.open(fileobj=io.BytesIO(data)) as bundle:
        return {item.name.removeprefix('package/'): bundle.extractfile(item).read() for item in bundle if item.isfile()}


def fit(name, source):
    """Run the patcher's own edits, but collect the ones that no longer fit instead of stopping at the first."""
    fits, missing = set(), set()

    def edit(text, edits):
        for before, after in edits:
            found = text.count(before) == 1
            (fits if found else missing).add(before)
            text = text.replace(before, after) if found else text
        return text

    patches.edit = edit
    patches.versions(name, source, patches.BETA_VERSION)
    return fits, missing


def main():
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    old, new = published(patches.BETA_VERSION), published(sys.argv[1])
    print(f'{patches.BETA_VERSION} -> {sys.argv[1]}')
    before, after = (json.loads(files['package.json']) for files in (old, new))
    for key in ('engines', 'dependencies'):
        print(f'{key}: ' + ('unchanged' if before[key] == after[key] else f'{before[key]} -> {after[key]}'))
    ffmpeg = [re.search(rb"FFMPEG_VERSION = '([^']+)'", files['dist/consts.js'])[1].decode() for files in (old, new)]
    print('minimum FFmpeg:', ' -> '.join(dict.fromkeys(ffmpeg)))
    broken = False
    for name, (path, digest) in patches.BETA_MODULES.items():
        source = new.get(path, b'')
        fits, missing = fit(name, source.decode())
        broken |= bool(missing)
        print(f'{path}: {hashlib.sha256(source).hexdigest()}', 'reviewed' if hashlib.sha256(source).hexdigest() == digest else 'CHANGED',
              f'- {len(fits)}/{len(fits | missing)} edits fit')
        for text in sorted(missing):
            print('  no longer fits:', text.strip().splitlines()[0])
    print('changed files:')
    for path in sorted(old.keys() | new.keys()):
        if old.get(path) != new.get(path):
            print(' ', 'added  ' if path not in old else 'removed' if path not in new else 'changed', path)
    raise SystemExit(broken)


if __name__ == '__main__':
    main()
