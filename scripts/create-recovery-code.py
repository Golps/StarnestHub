#!/usr/bin/env python3
"""Create a one-use recovery code on the hub, from an authenticated root shell."""
import hashlib, json, os, pwd, secrets, tempfile, time
from pathlib import Path

if os.geteuid() != 0:
    raise SystemExit('Run this command as root on the hub.')
state = Path('/var/lib/starnest-portal')
if not state.is_dir() or state.is_symlink():
    raise SystemExit('The portal state directory is unavailable.')
account = pwd.getpwnam('starnest-web')
code = secrets.token_urlsafe(32)
data = {'digest': hashlib.sha256(code.encode()).hexdigest(), 'expires': int(time.time() * 1000) + 10 * 60 * 1000}
fd, temporary = tempfile.mkstemp(prefix='.recovery-', dir=state)
try:
    os.fchmod(fd, 0o600)
    os.fchown(fd, account.pw_uid, account.pw_gid)
    with os.fdopen(fd, 'w') as out:
        json.dump(data, out)
        out.flush()
        os.fsync(out.fileno())
    os.replace(temporary, state / 'recovery-code.json')
finally:
    if os.path.exists(temporary):
        os.unlink(temporary)
print('Enter this one-time code on the Starnest sign-in page within 10 minutes:')
print(code)
