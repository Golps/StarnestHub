#!/usr/bin/env python3
"""Run isolated Starnest compatibility checks. No network or installation step."""
import argparse
import collections
import ctypes as c
import errno
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import tempfile
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
LOCK_SHA = 'c20f53f4fd0dea75d97948fe6110b153677d21b2ffecee696f0ab462de57a5ef'
VERSIONS = {'baseline': '0.4.4', 'beta': '1.0.0-beta.27'}


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def isolate():
    # Fail closed on unsupported hosts. The unprivileged filter is inherited by
    # Node, ffmpeg, the patcher's Python interpreter, tar and their descendants.
    require(sys.platform == 'linux', 'Use a disposable Linux development machine.')
    lib = c.CDLL('libseccomp.so.2')
    lib.seccomp_init.argtypes = [c.c_uint32]
    lib.seccomp_init.restype = c.c_void_p
    lib.seccomp_syscall_resolve_name.argtypes = [c.c_char_p]
    lib.seccomp_rule_add.argtypes = [c.c_void_p, c.c_uint32, c.c_int, c.c_uint]
    lib.seccomp_load.argtypes = [c.c_void_p]
    lib.seccomp_release.argtypes = [c.c_void_p]
    lib.seccomp_release.restype = None
    ctx = lib.seccomp_init(0x7fff0000)  # SCMP_ACT_ALLOW
    require(ctx, 'Cannot initialize seccomp')
    try:
        for op in (b'socket', b'bind', b'connect', b'listen', b'accept', b'accept4'):
            num = lib.seccomp_syscall_resolve_name(op)
            require(num != -1 and lib.seccomp_rule_add(ctx, 0x50000 | errno.EPERM, num, 0) == 0,
                    'Cannot deny socket operation ' + op.decode())
        require(lib.seccomp_load(ctx) == 0, 'Cannot load offline seccomp filter')
    finally:
        lib.seccomp_release(ctx)
    import socket
    try:
        with socket.socket():
            raise RuntimeError('Socket creation was not blocked')
    except PermissionError as error:
        require(error.errno == errno.EPERM, 'Unexpected isolation error')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def sources(directory=HERE):
    raw = (directory / 'sources.lock.json').read_bytes()
    require(sha(raw) == LOCK_SHA, 'Unexpected source lock. Review the manifest before updating its digest.')
    manifest = json.loads(raw)
    hashes = manifest['sha256']
    path = directory / 'sources.zip'
    require(path.is_file(), 'Missing sources.zip. Run prepare.py separately before going offline.')
    with ZipFile(path) as archive:
        require(sorted(archive.namelist()) == sorted(hashes), 'Source archive has extra, duplicate or missing files')
        for info in archive.infolist():
            require(info.file_size < 1024 * 1024, 'Oversized fixture')
        files = {key: archive.read(key) for key in hashes}
    for key, expected in hashes.items():
        require(sha(files[key]) == expected, 'Source integrity mismatch for ' + key)
    return files, manifest['sources']


def tree(path):
    return {str(p.relative_to(path)): sha(p.read_bytes()) for p in path.rglob('*') if p.is_file()}


def run_child(args, cwd, timeout=90, reject=False):
    env = dict(HOME=str(cwd), TMPDIR=str(cwd), PATH='/usr/bin:/bin', LANG='C.UTF-8',
               STARNEST_MEDIA_SOCKET=str(cwd/'unused.sock'), TZ='UTC')
    with subprocess.Popen(args, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True) as proc:
        try:
            out, err = proc.communicate(timeout=timeout)
        except BaseException:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.communicate()
            raise
    result = (out+err).decode('utf8', 'replace').replace(str(cwd), '<lab>').strip()
    require(proc.returncode == (1 if reject else 0),
            f'{Path(args[0]).name} exited {proc.returncode}: {result[:1200]}')
    return result


def stage(root, files, lane):
    for key, content in files.items():
        prefix, name = key.split('/', 1)
        if prefix == 'starnest':
            target = root / key
        elif prefix == lane:
            if name == 'src/HomeKitDevice/HomeKitDevice.js':
                name = 'dist/HomeKitDevice.js'
            elif name.startswith('src/'):
                name = 'dist/' + name[4:]
            target = root / 'plugin' / name
        else:
            continue
        require(target.resolve().is_relative_to(root), 'Unsafe source path')
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
    shutil.copytree(HERE/'tests', root/'tests', ignore=shutil.ignore_patterns('__pycache__'))


def exercise_policy(root, lane, node, rows):
    st, plugin, saved = root/'starnest', root/'plugin', root/'originals'
    script = st/'scripts/apply-camera-patches.py'
    spec = importlib.util.spec_from_file_location('reviewed_patcher', script)
    policy = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(policy)
    beta = lane == 'beta'
    package = json.loads((plugin/'package.json').read_bytes())
    engines = package['engines']

    def passed(key, title):
        rows.append(dict(id=key, status='pass', title=title))

    require(json.loads((st/'package.json').read_bytes())['version'] == '1.2.1', 'Unexpected Starnest')
    require('homebridge-nest-accfactory@0.4.4 ' in (st/'scripts/install-plugins.sh').read_text()
            and policy.VERSION == '0.4.4', 'Installer/patcher pin drift')
    require(package['name'] == 'homebridge-nest-accfactory' and package['version'] == VERSIONS[lane],
            'Unexpected Accfactory identity')
    expected = ('^2.6.0', '^22.20.0 || ^24 || ^26') if beta else ('^1.11.4 || ^2.4.0', '^22 || ^24 || ^26')
    require((engines['homebridge'], engines['node']) == expected, 'Unexpected declared engine range')
    passed('source.pins', 'Installer, patcher and package versions agree with the matrix')
    passed('source.engines', 'Declared Homebridge ' + expected[0] + ', Node ' + expected[1])

    matrix = {}
    for name, (relative, digest) in policy.MODULES.items():
        data = (plugin/relative).read_bytes()
        entries = [old for kind in ('CONTROLS','PERFORMANCE','MEDIA')
                   for old, _ in getattr(policy, kind).get(name, [])]
        source = data.decode()
        count = sum(source.count(old) == 1 for old in entries)
        matrix[relative] = dict(actual=sha(data), required=digest, matches=count, total=len(entries))
        wanted = {'camera':5, 'floodlight':2, 'system':1}[name] if beta else len(entries)
        require(count == wanted and (sha(data) == digest) != beta, 'Unexpected patch matrix for ' + name)
    passed('patch.contract', 'Verified SHA-256 and exact edit sites for camera, floodlight and system')

    def patch(*args, refusal=None):
        before = tree(root) if refusal else None
        result = run_child([sys.executable, '-IB', script, '--root', plugin, '--backup', saved, *args],
                           root, 20, reject=bool(refusal))
        if refusal:
            require(result == 'Nothing was changed. Review the camera patches: ' + refusal + '.',
                    'Unexpected refusal: ' + result)
            require(tree(root) == before, 'Refused patch changed files')

    if beta:
        patch(refusal='The plugin version changed')
        patch('--media', refusal='The plugin version changed')
        passed('patch.refusal', 'Beta rejected before writes in both installation modes')
        rows.append(dict(id='patch.install', title='Install through the unmodified 1.2.1 patch policy', status='blocked',
                         detail='Patcher requires 0.4.4. All three digests differ and 12/20 edit sites are missing.'))
    else:
        patch()
        camera = plugin/'dist/plugins/camera.js'
        system = plugin/'dist/system.js'
        require('CameraMedia' not in camera.read_text() and 'starnestSnapshots.get(' in system.read_text(),
                'Incorrect non-media patch state')
        pristine = (saved/'camera.js').read_bytes()

        def recording(raw):
            return raw.split(b'async *handleRecordingStreamRequest(sessionID) {', 1)[1].split(b'async handleSnapshotRequest', 1)[0]

        require(recording(pristine) and recording(camera.read_bytes()) == recording(pristine), 'HKSV body changed')
        patch('--media')
        require('new CameraMedia(this)' in camera.read_text() and recording(camera.read_bytes()) == recording(pristine),
                'Media hook missing or HKSV changed')
        passed('patch.install','Apply controls, then media, preserving the upstream recording delegate')
        final = tree(root)
        for name,(relative,digest) in policy.MODULES.items():
            original = (saved/(name+'.js')).read_bytes()
            require(sha(original) == digest, 'Backup mismatch')
            for state in policy.versions(name,original.decode()):
                (plugin/relative).write_bytes(state.encode())
                patch('--media')
                require(tree(root) == final, 'Non-idempotent patch state: ' + name)
        patch()
        require(tree(root) == final, 'Second pass removed the media hook')
        passed('patch.replay','Reinstall and recover every recognized intermediate state without losing media')
        untouched = system.read_bytes()
        system.write_bytes(untouched + b'\n// synthetic drift\n')
        patch('--media', refusal='dist/system.js has unknown changes')
        system.write_bytes(untouched)
        backup = saved/'system.js'
        clean_backup = backup.read_bytes()
        backup.write_bytes(b'untrusted')
        patch('--media', refusal='The saved plugin source changed')
        backup.write_bytes(clean_backup)
        require(tree(root) == final, 'Corruption probe did not restore clean state')
        passed('patch.refusal','Unknown source and corrupt originals rejected before writes')
    for relative,_ in policy.MODULES.values():
        run_child([node, '--check', plugin/relative], root, 15)
    passed('patch.syntax', 'All three staged JavaScript modules parse')
    return matrix


def verify_matrix(lane, rows):
    contract = json.loads((HERE/'tests/expected.json').read_bytes())
    expected = set(contract['required'])
    if lane == 'baseline':
        expected.update(contract['baselineOnly'])
    blockers = set(contract['betaBlockers']) if lane == 'beta' else set()
    actual = {row['id'] for row in rows}
    require(len(actual) == len(rows), 'Duplicate test ID')
    require(actual == expected, 'Missing or unexpected cases: ' + ', '.join(sorted(expected ^ actual)))
    blocked = {row['id'] for row in rows if row['status'] == 'blocked'}
    require(blocked == blockers, 'Changed blocker set: ' + ', '.join(sorted(blockers ^ blocked)))


def lane_run(lane, files, node):
    rows = []
    result = dict(version=VERSIONS[lane], checks=rows)
    with tempfile.TemporaryDirectory(prefix='starnest-lab-') as temp:
        root = Path(temp).resolve()
        try:
            stage(root, files, lane)
            result['patchFiles'] = exercise_policy(root, lane, node, rows)
            snapshot = (tree(root/'plugin'), tree(root/'starnest'))
            run_child([node, '--permission', '--allow-child-process', '--allow-fs-read='+str(root),
                       '--allow-fs-write='+str(root), '--unhandled-rejections=strict', 'tests/worker.mjs', lane], root)
            rows.extend(json.loads((root/'rows.json').read_bytes()))
            require(snapshot == (tree(root/'plugin'), tree(root/'starnest')), 'Behavior probes altered staged sources')
            rows.append(dict(id='safety.sources',status='pass',title='Behavior probes left both staged source trees unchanged'))
            verify_matrix(lane, rows)
        except Exception as error:
            rows.append(dict(id='runner', status='fail', title='Complete isolated lane',
                             detail=str(error).replace(str(root), '<lab>')[:1600]))
    result['totals'] = dict(collections.Counter(r['status'] for r in rows))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--only', choices=VERSIONS)
    parser.add_argument('--strict', action='store_true', help='Exit 2 on known beta incompatibilities')
    parser.add_argument('--json', action='store_true', help='Write structured results to stdout')
    args = parser.parse_args()
    os.umask(0o077)
    sys.dont_write_bytecode = True
    isolate()
    files, origins = sources()
    node = shutil.which('node')
    require(node, 'Node.js is required')
    with tempfile.TemporaryDirectory(prefix='starnest-preflight-') as scratch:
        root = Path(scratch).resolve()
        node = str(Path(node).resolve())
        version = run_child([node,'-v'],root)
        major,minor,_ = map(int, version[1:].split('.'))
        require((major == 22 and minor >= 20) or major in (24,26), 'Use Node 22.20+, 24.x or 26.x')
        versions = {'node':version, 'python':sys.version.split()[0]}
        for binary, option in [('tar','--version'), ('gzip','--version'), ('ffmpeg','-version'),
                               ('ffprobe','-version'), ('openssl','version')]:
            versions[binary] = run_child([binary,option], root, 10).splitlines()[0]
    lanes = {k:lane_run(k, files, node) for k in VERSIONS if not args.only or args.only==k}
    statuses = {row['status'] for lane in lanes.values() for row in lane['checks']}
    error = bool(statuses - {'pass','blocked'})
    blocked = 'blocked' in statuses
    verdict = 'failure' if error else 'incompatibilities' if blocked else 'pass'
    report = dict(starnest='1.2.1', verdict=verdict, tools=versions, sources=origins, lanes=lanes,
                  scope='Offline fixtures. No live Homebridge, Apple, Google, MediaMTX server or vault.')
    if args.json:
        print(json.dumps(report,indent=2))
    else:
        print(report['scope'])
        for name, lane in lanes.items():
            print('\nAccfactory',lane['version'],lane['totals'])
            for row in lane['checks']:
                print(f"  {row['status'].upper():7} {row['id']:22} {row['title']}")
                if 'detail' in row:
                    print(' '*10+row['detail'])
        print('\nVerdict:', verdict, '(--strict treats known blockers as nonzero)')
    return 1 if error else 2 if args.strict and blocked else 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as error:
        print('Harness error:', error, file=sys.stderr)
        sys.exit(1)
