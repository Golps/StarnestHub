import "./files.mjs";
// Additional tripwires for programming mistakes. Linux seccomp is applied by run.py
// before the test subtree starts, including to all external media/archive tools.
import assert from 'node:assert/strict';
import {syncBuiltinESMExports} from 'node:module';
import net from 'node:net';
import os from 'node:os';
import dgram from 'node:dgram';
import child from 'node:child_process';
import {networkInterfaces} from './recorder-io.mjs';

assert.ok(process.permission && process.permission.has('fs.write', process.cwd()));
assert.ok(!process.permission.has('fs.read','/var/lib/homebridge/config.json'));
assert.ok(!process.permission.has('fs.write','/etc/starnest'));
const attempts = [];
const deny = operation => () => {
  attempts.push(operation);
  throw Error('Offline test blocked ' + operation);
};
net.Socket.prototype.connect = deny('connect');
net.Server.prototype.listen = deny('listen');
dgram.createSocket = deny('UDP');
globalThis.fetch = deny('fetch');
os.networkInterfaces = networkInterfaces;
for (const key of ['exec','execSync','fork','execFile','spawnSync']) child[key] = deny(key);
for (const key of ['spawn','execFileSync']) {
  const original = child[key];
  child[key] = (binary, args, options = {}) => {
    if (!['tar','ffprobe','ffmpeg','openssl'].includes(binary) || options.shell || !Array.isArray(args))
      return deny('child process')();
    return original(binary, args, options);
  };
}
syncBuiltinESMExports();
export function verifyGuard() {
  assert.deepEqual(attempts, [], 'A blocked operation was attempted');
}
