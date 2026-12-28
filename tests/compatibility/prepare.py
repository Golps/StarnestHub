#!/usr/bin/env python3
"""Build a local source cache, separately from the network-disabled runner."""
from io import BytesIO
from pathlib import Path
import json
import os
import runpy
import tempfile
import time
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent
runner = runpy.run_path(str(HERE/'run.py'))
sha, require = runner['sha'], runner['require']


def download(url):
    for attempt in range(3):
        try:
            with urlopen(url, timeout=45) as response:
                # No tokens, credentials, git checkout, npm lifecycle hooks or archive extraction.
                data = response.read(64 * 1024 * 1024 + 1)
            require(len(data) <= 64 * 1024 * 1024, 'Source download too large')
            return data
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def collect(lock, fetch):
    # The longest matching prefix selects the right HomeKitDevice gitlink.
    wanted = lock['sha256']
    origins = lock['sources']
    grouped = {prefix: [] for prefix in origins}
    for name in wanted:
        prefix = max((p for p in origins if name.startswith(p + '/')), key=len)
        grouped[prefix].append(name)
    files = {}
    for prefix, names in grouped.items():
        repo = origins[prefix]['url'].split('github.com/')[1].split('/tree/')[0]
        ref = origins[prefix]['commit']
        url = f'https://codeload.github.com/{repo}/zip/{ref}'
        with ZipFile(BytesIO(fetch(url))) as archive:
            for name in names:
                relative = name[len(prefix)+1:]
                entries = [i for i in archive.infolist() if i.filename.partition('/')[2] == relative]
                require(len(entries) == 1 and entries[0].file_size < 1024 * 1024, 'Missing or invalid input: '+name)
                data = archive.read(entries[0])
                require(sha(data) == wanted[name], 'Checksum mismatch: '+name)
                files[name] = data
    return files


def pack(files, target):
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        partial = Path(temp)/'verified.zip'
        with ZipFile(partial,'w') as archive:
            for name, data in sorted(files.items()):
                archive.writestr(ZipInfo(name),data,compress_type=ZIP_DEFLATED)
        os.replace(partial, target)


if __name__ == '__main__':
    raw = (HERE/'sources.lock.json').read_bytes()
    require(sha(raw) == runner['LOCK_SHA'], 'Source lock mismatch')
    target = HERE/'sources.zip'
    if target.exists():
        runner['sources']()
        print('Existing source cache verified.')
    else:
        files = collect(json.loads(raw), download)
        pack(files, target)
        print(f'Verified {len(files)} files in sources.zip. The test run can now be offline.')
