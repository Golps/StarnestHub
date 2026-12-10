import contextlib, hashlib, io, json, os, pathlib, pwd, runpy, tempfile, time
from unittest.mock import patch

with tempfile.TemporaryDirectory() as directory:
    state = pathlib.Path(directory)
    actual_path = pathlib.Path
    def mapped_path(value):
        return state if value == '/var/lib/starnest-portal' else actual_path(value)
    with patch.object(os, 'geteuid', return_value=0), patch.object(os, 'fchown'), patch.object(pwd, 'getpwnam', return_value=pwd.getpwuid(os.getuid())), patch.object(pathlib, 'Path', side_effect=mapped_path), contextlib.redirect_stdout(io.StringIO()) as output:
        runpy.run_path('scripts/create-recovery-code.py', run_name='__main__')
    code = output.getvalue().splitlines()[-1]
    saved = json.loads((state / 'recovery-code.json').read_text())
    assert len(code) == 43
    assert saved['digest'] == hashlib.sha256(code.encode()).hexdigest()
    assert time.time() * 1000 < saved['expires'] <= time.time() * 1000 + 600000
    assert (state / 'recovery-code.json').stat().st_mode & 0o777 == 0o600
print('Recovery code generation, digest, expiry and file permissions passed.')
