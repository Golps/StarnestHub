import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openBackup, sealBackup, validPassphrase} from '../portal/backup.mjs';
import {restore} from '../scripts/restore-backup.mjs';

const passphrase = 'synthetic passphrase';
async function sealed(options) {
  const chunks = [];
  for await (const chunk of sealBackup(options)) chunks.push(chunk);
  return Buffer.concat(chunks);
}
async function hub(root, label) {
  const paths = Object.fromEntries(['bridge', 'portal', 'tls', 'maintenance'].map(name => [name, join(root, label, name)]));
  for (const path of Object.values(paths)) await mkdir(path, {recursive:true});
  paths.publicCertificate = join(root, label, 'share/portal.crt');
  await mkdir(join(paths.bridge, 'persist'));
  await writeFile(join(paths.bridge, 'config.json'), JSON.stringify({bridge:{username:label, pin:'123-45-678'}, platforms:[{platform:'config', host:'0.0.0.0'}]}));
  await writeFile(join(paths.bridge, 'persist/pairing.json'), label);
  await writeFile(join(paths.portal, 'video-security.json'), JSON.stringify({label}));
  await writeFile(join(paths.portal, 'sessions.json'), 'private-session');
  await writeFile(join(paths.tls, 'key.pem'), 'key ' + label);
  await writeFile(join(paths.tls, 'cert.pem'), 'cert ' + label);
  return paths;
}
async function pack(root, paths) {
  const folder = await mkdtemp(join(root, 'pack-'));
  execFileSync('cp', ['-r', paths.bridge, join(folder, 'storage')]);
  const file = join(folder, 'bridge.tar.gz');
  execFileSync('tar', ['-czf', file, '-C', folder, 'storage']);
  return sealed({passphrase, version:'1.1.0', stateDir:paths.portal, tlsKey:join(paths.tls, 'key.pem'),
    tlsCert:join(paths.tls, 'cert.pem'), archive:createReadStream(file)});
}

test('a backup moves pairing, passkeys and trust to a new hub', async t => {
  const root = await mkdtemp(join(tmpdir(), 'starnest-backup-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const old = await hub(root, 'old'), fresh = await hub(root, 'fresh');
  const file = await pack(root, old);
  for (const secret of ['old', '123-45-678', 'private-session', 'key old']) assert(!file.includes(secret));
  const backup = await openBackup(file, passphrase);
  assert(!JSON.stringify(backup.portal).includes(Buffer.from('private-session').toString('base64')));
  const previous = await restore(backup, fresh);
  const config = JSON.parse(await readFile(join(fresh.bridge, 'config.json')));
  assert.equal(config.bridge.username, 'old');
  assert.equal(config.platforms[0].host, '127.0.0.1');
  assert.equal(await readFile(join(fresh.bridge, 'persist/pairing.json'), 'utf8'), 'old');
  assert.equal(await readFile(join(fresh.portal, 'video-security.json'), 'utf8'), '{"label":"old"}');
  assert.equal(await readFile(join(fresh.tls, 'key.pem'), 'utf8'), 'key old');
  assert.equal(await readFile(fresh.publicCertificate, 'utf8'), 'cert old');
  assert.equal((await stat(join(fresh.tls, 'key.pem'))).mode & 0o777, 0o640);
  // The replaced identity stays recoverable, and nothing temporary is left behind.
  assert.equal(await readFile(join(previous, 'bridge/persist/pairing.json'), 'utf8'), 'fresh');
  assert.equal((await readdir(fresh.maintenance)).length, 1);
  assert(!(await readdir(fresh.bridge)).some(name => name.includes('restoring')));
});

test('a wrong passphrase, damage or a hostile archive changes nothing', async t => {
  const root = await mkdtemp(join(tmpdir(), 'starnest-backup-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const old = await hub(root, 'old'), fresh = await hub(root, 'fresh');
  const file = await pack(root, old);
  await assert.rejects(openBackup(file, 'another passphrase'), /passphrase is wrong/);
  await assert.rejects(openBackup(file.subarray(0, -40), passphrase), /incomplete/);
  const damaged = Buffer.from(file);
  damaged[20] ^= 1;
  await assert.rejects(openBackup(damaged, passphrase), /passphrase is wrong/);
  await assert.rejects(openBackup(Buffer.alloc(200), passphrase), /not a Starnest backup/);
  await symlink('pairing.json', join(old.bridge, 'persist/link'));
  await assert.rejects(restore(await openBackup(await pack(root, old), passphrase), fresh), /unexpected file type/);
  assert.equal(JSON.parse(await readFile(join(fresh.bridge, 'config.json'))).bridge.username, 'fresh');
  assert.equal((await readdir(fresh.maintenance)).length, 0);
});

test('short passphrases are refused', () => {
  assert.equal(validPassphrase('elevenchars'), false);
  assert.equal(validPassphrase('twelve chars'), true);
  assert.equal(validPassphrase(undefined), false);
});
