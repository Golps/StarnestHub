"""Negative controls for preparation, isolation and result accounting. Run with -I."""
from io import BytesIO
import json
from pathlib import Path
import runpy
import shutil
import sys
import tempfile
import unittest
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
prepare = runpy.run_path(str(HERE/'prepare.py'))
runner = prepare['runner']
verify = runner['verify_matrix']
LOCK = json.loads((HERE/'sources.lock.json').read_bytes())


class Controls(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        runner['isolate']()
        cls.files, _ = runner['sources']()

    def test_archive_construction_and_gitlink_selection(self):
        def github(url):
            origin = next(prefix for prefix, info in LOCK['sources'].items() if url.endswith(info['commit']))
            data = BytesIO()
            with ZipFile(data, 'w') as archive:
                for key, raw in self.files.items():
                    if key.startswith(origin+'/') and '/HomeKitDevice/' not in key[len(origin):]:
                        archive.writestr('root/'+key[len(origin)+1:],raw)
            return data.getvalue()
        self.assertEqual(prepare['collect'](LOCK, github), self.files)

    def test_corrupt_input(self):
        with tempfile.TemporaryDirectory() as tmp:
            here = Path(tmp)
            shutil.copyfile(HERE/'sources.lock.json',here/'sources.lock.json')
            altered = dict(self.files)
            altered['beta/src/system.js'] += b'// unexpected'
            prepare['pack'](altered, here/'sources.zip')
            with self.assertRaisesRegex(RuntimeError,'Source integrity mismatch'):
                runner['sources'](here)

    def test_missing_duplicate_and_false_blocker(self):
        contract = json.loads((HERE/'tests/expected.json').read_bytes())
        self.assertEqual(contract['baselineOnly'], [])
        self.assertEqual(contract['betaBlockers'], [])
        mandatory = {'patch.install', 'patch.replay', 'camera.motion', 'camera.light-opt-in',
                     'camera.events', 'stream.publisher', 'stream.episodes', 'stream.dispatch', 'stream.mute', 'stream.recording-window',
                     'recording.revocation', 'recording.event-retry', 'recording.pressure',
                     'recording.catalog', 'recording.publisher-timeout', 'rtsps.reconfigure',
                     'google.routing', 'google.session', 'google.discovery', 'google.camera-mapping',
                     'google.camera-scope', 'google.preflight', 'google.refusal', 'google.parity', 'google.pending',
                     'modern.selection', 'modern.controller', 'modern.privacy', 'modern.publisher',
                     'pairing.pilot'}
        self.assertTrue(mandatory.issubset(contract['required']))
        for lane in ('baseline', 'beta'):
            with self.subTest(lane=lane):
                rows = [dict(id=k, status='pass') for k in contract['required']]
                verify(lane, rows)
                with self.assertRaisesRegex(RuntimeError, 'Missing'):
                    verify(lane, rows[1:])
                with self.assertRaisesRegex(RuntimeError, 'Duplicate'):
                    verify(lane, rows+rows[:1])
                for row in rows:
                    if row['id'] in mandatory:
                        for status, message in [('blocked','Changed blocker'), ('xpass','Non-passing'),
                                                ('fail','Non-passing'), ('skip','Non-passing')]:
                            row['status'] = status
                            with self.assertRaisesRegex(RuntimeError, message):
                                verify(lane, rows)
                        row['status'] = 'pass'

    def test_offline_child(self):
        with tempfile.TemporaryDirectory() as tmp:
            code = """import socket
try:
    socket.socket()
except PermissionError:
    exit(0)
exit(1)"""
            runner['run_child']([sys.executable,'-I','-c',code],Path(tmp))

    def test_unrelated_exception_and_unexpected_success(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            tests = root/'tests'
            tests.mkdir()
            for name in ('guard','files','recorder-io','worker'):
                shutil.copyfile(HERE/'tests'/(name+'.mjs'),tests/(name+'.mjs'))
            # Same text without a matching assertion must not become a known blocker.
            (tests/'portal.mjs').write_text("""
export async function run({check}) {
  await check('wrong-error','wrong error',async()=>{throw Error('known');},'known');
  await check('unexpected-success','unexpected pass',async()=>{},'known');
}
""")
            runner['run_child']([shutil.which('node'),'--permission','--allow-child-process',
                                 '--allow-fs-read='+str(root),'--allow-fs-write='+str(root),
                                 'tests/worker.mjs','beta'], root)
            rows = json.loads((root/'rows.json').read_bytes())
            self.assertEqual([r['status'] for r in rows[:2]],['fail','xpass'])
            self.assertTrue(any(r['id']=='camera.setup' and r['status']=='fail' for r in rows))


if __name__ == '__main__':
    unittest.main()
