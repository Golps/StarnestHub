import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import fs, {mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openBackup, sealBackup, validPassphrase} from '../portal/backup.mjs';
import {createVideoSecurity} from '../portal/video-security.mjs';
import {restore, restoreWithServices} from '../scripts/restore-backup.mjs';

const passphrase = 'synthetic passphrase';
const oldUsername = '02:00:00:00:00:ab', freshUsername = '02:00:00:00:00:CD';
const stop = ['stop', 'starnest-connectivity.timer', 'starnest-bridge-auth.timer',
  'starnest-connectivity.service', 'starnest-bridge-auth.service', 'starnest-portal.service', 'homebridge.service'];
const start = ['start', 'homebridge.service', 'starnest-bridge-auth.service', 'starnest-portal.service',
  'starnest-bridge-auth.timer', 'starnest-connectivity.timer'];
function security(label) {
  return {
    version:1, userId:label, passwordFallback:false,
    providers:{icloud:true, google:false, 'security-key':false},
    credentials:[{key:label, provider:'icloud', label, id:'synthetic-' + label, publicKey:'fixture', counter:0}],
  };
}
async function sealed(options) {
  const chunks = [];
  for await (const chunk of sealBackup(options)) chunks.push(chunk);
  return Buffer.concat(chunks);
}
async function hub(root, label, username = label === 'fresh' ? freshUsername : oldUsername) {
  const paths = Object.fromEntries(['bridge', 'portal', 'tls', 'maintenance'].map(name => [name, join(root, label, name)]));
  for (const path of Object.values(paths)) await mkdir(path, {recursive:true});
  paths.publicCertificate = join(root, label, 'share/portal.crt');
  paths.lock = join(root, label, 'starnest-install.lock');
  await mkdir(join(paths.bridge, 'persist'));
  await writeFile(join(paths.bridge, 'config.json'), JSON.stringify({bridge:{username, pin:'123-45-678'}, platforms:[{platform:'config', host:'0.0.0.0'}]}));
  if (label !== 'fresh') await writeFile(join(paths.bridge, 'auth.json'),
    JSON.stringify([{id:1, username:'fixture', admin:true, hash:randomBytes(32).toString('hex')}]));
  paths.identity = join(paths.bridge, 'persist', 'AccessoryInfo.' + username.replaceAll(':', '').toUpperCase() + '.json');
  await writeFile(paths.identity, JSON.stringify({signSk:randomBytes(64).toString('hex'), signPk:randomBytes(32).toString('hex')}));
  await writeFile(join(paths.bridge, 'persist/pairing.json'), label);
  await writeFile(join(paths.portal, 'video-security.json'), JSON.stringify(security(label)));
  await writeFile(join(paths.portal, 'sessions.json'), 'private-session');
  await writeFile(join(paths.portal, 'recovery-code.json'), JSON.stringify({label}));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
    '-days', '1', '-subj', '/CN=starnest.local', '-keyout', 'key.pem', '-out', 'cert.pem'], {cwd:paths.tls, stdio:'pipe'});
  return paths;
}
async function bridgeArchive(root, paths) {
  const folder = await mkdtemp(join(root, 'pack-'));
  execFileSync('cp', ['-r', paths.bridge, join(folder, 'storage')]);
  const file = join(folder, 'bridge.tar.gz');
  execFileSync('tar', ['-czf', file, '-C', folder, 'storage']);
  return file;
}
async function pack(root, paths) {
  const file = await bridgeArchive(root, paths);
  return sealed({passphrase, version:'1.1.0', stateDir:paths.portal, tlsKey:join(paths.tls, 'key.pem'),
    tlsCert:join(paths.tls, 'cert.pem'), archive:createReadStream(file)});
}

function beforeRename(t, check) {
  const rename = fs.rename;
  const mock = t.mock.method(fs, 'rename', async (from, to) => {
    check(from, to);
    return rename(from, to);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
}

test('a backup moves pairing, passkeys and trust to a new hub', async t => {
  const root = await mkdtemp(join(tmpdir(), 'starnest-backup-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const old = await hub(root, 'old'), fresh = await hub(root, 'fresh');
  const file = await pack(root, old);
  for (const secret of ['old', '123-45-678', 'private-session', await readFile(join(old.tls, 'key.pem'))]) assert(!file.includes(secret));
  const backup = await openBackup(file, passphrase);
  assert(!JSON.stringify(backup.portal).includes(Buffer.from('private-session').toString('base64')));
  const actions = [];
  const previous = await restoreWithServices(backup, fresh, (...args) => actions.push(args));
  assert.deepEqual(actions, [stop, start]);
  const config = JSON.parse(await readFile(join(fresh.bridge, 'config.json')));
  assert.equal(config.bridge.username, oldUsername);
  assert((await readFile(join(fresh.bridge, 'persist/AccessoryInfo.0200000000AB.json'))).equals(await readFile(old.identity)));
  assert.equal(config.platforms[0].host, '127.0.0.1');
  assert.equal(await readFile(join(fresh.bridge, 'persist/pairing.json'), 'utf8'), 'old');
  assert.equal(await readFile(join(fresh.portal, 'video-security.json'), 'utf8'), JSON.stringify(security('old')));
  const portal = await createVideoSecurity({stateDir:fresh.portal});
  assert.equal(portal.status({headers:{}}).providers.icloud, true);
  assert.equal(portal.status({headers:{}}).passwordFallback, false);
  for (const name of ['sessions.json', 'recovery-code.json']) {
    assert(!Object.hasOwn(backup.portal, name));
    await assert.rejects(readFile(join(fresh.portal, name)), {code:'ENOENT'});
  }
  for (const name of ['key.pem', 'cert.pem'])
    assert.ok((await readFile(join(fresh.tls, name))).equals(await readFile(join(old.tls, name))));
  assert.ok((await readFile(fresh.publicCertificate)).equals(await readFile(join(old.tls, 'cert.pem'))));
  assert.equal((await stat(join(fresh.tls, 'key.pem'))).mode & 0o777, 0o640);
  // The replaced identity stays recoverable, and nothing temporary is left behind.
  assert.equal(await readFile(join(previous, 'bridge/persist/pairing.json'), 'utf8'), 'fresh');
  assert.equal((await readdir(fresh.maintenance)).length, 1);
  assert(!(await readdir(fresh.bridge)).some(name => name.includes('restoring')));
});

test('an older backup without portal files retires stale destination state and preserves a snapshot', async t => {
  const root = await mkdtemp(join(tmpdir(), 'starnest-backup-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const old = await hub(root, 'old'), fresh = await hub(root, 'fresh');
  await mkdir(join(fresh.bridge, 'accessories'));
  const cache = 'accessories/cachedAccessories';
  await writeFile(join(fresh.bridge, cache), 'prior accessories');
  await rm(join(old.portal, 'video-security.json'));
  await writeFile(join(fresh.portal, 'devices.json'), '[{"serial":"prior"}]');
  await writeFile(join(fresh.portal, 'photo-selection.json'), '{"prior":"fixture"}');
  const originals = new Map();
  for (const name of await readdir(fresh.portal)) originals.set(name, await readFile(join(fresh.portal, name)));
  await writeFile(join(fresh.portal, 'unrelated'), 'untouched');
  const backup = await openBackup(await pack(root, old), passphrase);
  assert.deepEqual(backup.portal, {});
  const previous = await restore(backup, fresh);
  await assert.rejects(stat(join(fresh.bridge, 'accessories')), {code:'ENOENT'});
  assert.equal(await readFile(join(previous, 'bridge', cache), 'utf8'), 'prior accessories');
  assert.deepEqual(await readdir(fresh.portal), ['unrelated']);
  for (const [name, data] of originals)
    assert(data.equals(await readFile(join(previous, 'portal', name))));
  const portal = await createVideoSecurity({stateDir:fresh.portal});
  const status = portal.status({headers:{}});
  assert.equal(status.passwordFallback, true);
  assert.equal(status.providers.icloud, false);
  assert((await readFile(join(old.bridge, 'auth.json'))).equals(await readFile(join(fresh.bridge, 'auth.json'))));
});

test('an install or second restore cannot interrupt a pairing swap, even during restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'starnest-backup-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const old = await hub(root, 'old'), fresh = await hub(root, 'fresh');
  const backup = await openBackup(await pack(root, old), passphrase);
  const lock = await fs.open(fresh.lock, 'a', 0o600);
  const actions = [];
  try {
    execFileSync('flock', ['-n', '3'], {stdio:['ignore', 'ignore', 'pipe', lock.fd]});
    await assert.rejects(restoreWithServices(backup, fresh, (...args) => actions.push(args)), /already in progress/);
    assert.deepEqual(actions, []);
    assert.equal(await readFile(join(fresh.bridge, 'persist/pairing.json'), 'utf8'), 'fresh');
  } finally { await lock.close(); }
  const checkLock = () => assert.throws(() => execFileSync('flock', ['-n', fresh.lock, 'true']), {status:1});
  beforeRename(t, checkLock);
  await restoreWithServices(backup, fresh, (...args) => { checkLock(); actions.push(args); });
  assert.deepEqual(actions, [stop, start]);
  execFileSync('flock', ['-n', fresh.lock, 'true']);
  assert.equal(await readFile(join(fresh.bridge, 'persist/pairing.json'), 'utf8'), 'old');
});

test('a restart failure reports the committed restore and releases the installation lock', async t => {
  const root = await mkdtemp(join(tmpdir(), 'starnest-backup-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const old = await hub(root, 'old'), fresh = await hub(root, 'fresh');
  const backup = await openBackup(await pack(root, old), passphrase);
  const actions = [];
  await assert.rejects(restoreWithServices(backup, fresh, (...args) => {
    actions.push(args);
    if (args[0] === 'stop') throw Error('synthetic partial stop');
  }), /synthetic partial stop/);
  assert.deepEqual(actions, [stop, start]);
  assert.equal(await readFile(join(fresh.bridge, 'persist/pairing.json'), 'utf8'), 'fresh');
  assert.deepEqual(await readdir(fresh.maintenance), []);
  await assert.rejects(restoreWithServices(backup, fresh, action => {
    if (action === 'start') throw Error('synthetic start failure');
  }), /restored.*restart.*before-restore-/i);
  assert.equal(await readFile(join(fresh.bridge, 'persist/pairing.json'), 'utf8'), 'old');
  execFileSync('flock', ['-n', fresh.lock, 'true']);
});

test('a missing or invalid administrator cannot replace the destination owner', async t => {
  const root = await mkdtemp(join(tmpdir(), 'starnest-backup-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const old = await hub(root, 'old'), fresh = await hub(root, 'fresh');
  const auth = join(old.bridge, 'auth.json'), current = join(fresh.bridge, 'auth.json');
  const owner = JSON.stringify([{username:'previous', admin:true, hash:randomBytes(32).toString('hex')}]);
  await writeFile(current, owner);
  const backup = await openBackup(await pack(root, old), passphrase);
  beforeRename(t, () => assert.fail('Admin validation must precede any file swap'));
  for (const value of [null, 'private malformed data', '{}', '[]', '[{"username":"fixture","admin":false}]',
    '[{"username":"","admin":true}]', '[{"admin":true}]']) {
    if (value === null) await rm(auth);
    else await writeFile(auth, value);
    const archive = await readFile(await bridgeArchive(root, old));
    for (const portal of [backup.portal, {}])
      await assert.rejects(restore({...backup, archive, portal}, fresh),
        {message:'The backup has missing or invalid Homebridge administrator data.'});
  }
  assert.deepEqual(await readdir(fresh.maintenance), []);
  assert((await readFile(current, 'utf8')) === owner);
  assert.equal(await readFile(join(fresh.bridge, 'persist/pairing.json'), 'utf8'), 'fresh');
  assert.equal(await readFile(join(fresh.portal, 'video-security.json'), 'utf8'), JSON.stringify(security('fresh')));
});

test('invalid explicit portal sign-in state fails before any identity swap', async t => {
  const root = await mkdtemp(join(tmpdir(), 'starnest-backup-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const old = await hub(root, 'old'), fresh = await hub(root, 'fresh');
  const backup = await openBackup(await pack(root, old), passphrase);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64');
  const valid = security('old');
  const unreadable = Buffer.from(JSON.stringify(valid));
  unreadable[unreadable.indexOf('old')] = 0xff;
  beforeRename(t, () => assert.fail('A malformed backup must fail before replacement'));
  for (const value of [null, '', false, 'invalid', encode(valid) + '!', unreadable.toString('base64'),
    Buffer.from('private malformed data').toString('base64'), encode(null), encode({label:'old'}),
    ...[{version:2}, {userId:42}, {credentials:{}}, {providers:{icloud:true}}].map(change => encode({...valid, ...change}))]) {
    backup.portal['video-security.json'] = value;
    await assert.rejects(restore(backup, fresh), /^(Error: )?(Invalid|Unreadable) portal (backup file video-security\.json|sign-in data\.)$/);
  }
  assert.deepEqual(await readdir(fresh.maintenance), []);
  assert.equal(await readFile(join(fresh.portal, 'video-security.json'), 'utf8'), JSON.stringify(security('fresh')));
  assert.equal(await readFile(join(fresh.bridge, 'persist/pairing.json'), 'utf8'), 'fresh');
});

test('a portal certificate renewal between reads cannot create an unusable backup', async t => {
  const root = await mkdtemp(join(tmpdir(), 'starnest-backup-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const old = await hub(root, 'old'), renewal = await hub(root, 'renewal');
  const tlsKey = join(old.tls, 'key.pem'), tlsCert = join(old.tls, 'cert.pem');
  const read = fs.readFile;
  let rotated = false;
  const mock = t.mock.method(fs, 'readFile', async (path, ...args) => {
    const data = await read(path, ...args);
    if (path === tlsKey && !rotated) {
      await fs.rename(join(renewal.tls, 'key.pem'), tlsKey);
      await fs.rename(join(renewal.tls, 'cert.pem'), tlsCert);
      rotated = true;
    }
    return data;
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
  const parts = [];
  await assert.rejects(async () => {
    for await (const part of sealBackup({passphrase, stateDir:old.portal, tlsKey, tlsCert, archive:[]}))
      parts.push(part);
  }, /portal certificate and key/);
  assert.equal(rotated, true);
  assert.equal(parts.length, 0);
  await openBackup(await pack(root, old), passphrase);
});

test('a restored hub keeps renewing the certificate its devices trust', async t => {
  const root = await mkdtemp(join(tmpdir(), 'starnest-backup-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const old = await hub(root, 'old'), fresh = await hub(root, 'fresh'), first = await hub(root, 'first');
  const script = new URL('../scripts/portal-certificate.sh', import.meta.url).pathname;
  for (const paths of [old, fresh]) execFileSync('bash', [script, '--renew', '192.168.1.5'],
    {stdio:'pipe', env:{...process.env, STARNEST_TLS_DIR:paths.tls, STARNEST_PUBLIC_CERT:paths.publicCertificate}});
  const read = (paths, name) => readFile(join(paths.tls, name), 'utf8');
  const other = await read(fresh, 'authority-key.pem');
  const backup = await openBackup(await pack(root, old), passphrase);
  const mixed = {...backup, tls:{...backup.tls, authorityKey:Buffer.from(other).toString('base64')}};
  await assert.rejects(restore(mixed, fresh), /portal certificate and key/);
  await restore(backup, fresh);
  for (const name of ['authority.pem', 'authority-key.pem', 'cert.pem', 'key.pem']) assert.equal(await read(fresh, name), await read(old, name));
  assert.equal(await readFile(fresh.publicCertificate, 'utf8'), await read(old, 'authority.pem'));
  // A backup from before hubs had an authority must not be paired with this hub's.
  await restore(await openBackup(await pack(root, first), passphrase), fresh, Date.now() + 1000);
  await assert.rejects(read(fresh, 'authority.pem'), {code:'ENOENT'});
  assert.equal(await read(fresh, 'cert.pem'), await read(first, 'cert.pem'));
});

test('an invalid portal certificate or mismatched key cannot replace a working hub', async t => {
  const root = await mkdtemp(join(tmpdir(), 'starnest-backup-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const old = await hub(root, 'old'), fresh = await hub(root, 'fresh');
  const backup = await openBackup(await pack(root, old), passphrase);
  const identity = await readFile(fresh.identity), cert = await readFile(join(fresh.tls, 'cert.pem'));
  const key = await readFile(join(fresh.tls, 'key.pem'));
  beforeRename(t, () => assert.fail('Invalid TLS must fail before replacement'));
  for (const change of [{key:key.toString('base64')}, {cert:cert.toString('base64')}, {key:''}, {cert:null},
    {key:Buffer.from('bad key').toString('base64')}, {cert:Buffer.from('bad certificate').toString('base64')},
    {key:backup.tls.key + '!'}, {cert:backup.tls.cert + '!'}]) {
    const invalid = {...backup, tls:{...backup.tls, ...change}};
    await assert.rejects(restore(invalid, fresh), /portal certificate and key/);
    await assert.rejects(restoreWithServices(invalid, fresh, () => assert.fail('Unexpected service action')),
      /portal certificate and key/);
  }
  assert.deepEqual(await readdir(fresh.maintenance), []);
  assert.ok(identity.equals(await readFile(fresh.identity)));
  assert.ok(key.equals(await readFile(join(fresh.tls, 'key.pem'))));
  assert.ok(cert.equals(await readFile(join(fresh.tls, 'cert.pem'))));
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
  assert.equal(JSON.parse(await readFile(join(fresh.bridge, 'config.json'))).bridge.username, freshUsername);
  assert.equal((await readdir(fresh.maintenance)).length, 0);
});

test('missing, empty or malformed pairing storage cannot replace a working identity', async t => {
  const root = await mkdtemp(join(tmpdir(), 'starnest-backup-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const fresh = await hub(root, 'fresh');
  const identity = await readFile(fresh.identity);
  for (const kind of ['missing', 'file', 'empty', 'accessories', 'auth', 'child', 'directory', 'json', 'secret', 'public']) {
    const old = await hub(root, kind);
    const persist = join(old.bridge, 'persist');
    if (kind === 'missing' || kind === 'file') await rm(persist, {recursive:true});
    if (kind === 'file') await writeFile(persist, 'wrong type');
    if (kind === 'empty') { await rm(join(persist, 'pairing.json')); await rm(old.identity); }
    if (kind === 'accessories') await writeFile(join(old.bridge, 'accessories'), 'wrong type');
    if (kind === 'auth') { await rm(join(old.bridge, 'auth.json')); await mkdir(join(old.bridge, 'auth.json')); }
    if (kind === 'child') await fs.rename(old.identity, join(persist, 'AccessoryInfo.020000000011.json'));
    if (kind === 'directory') { await rm(old.identity); await mkdir(old.identity); }
    if (kind === 'json') await writeFile(old.identity, 'invalid JSON');
    if (kind === 'secret' || kind === 'public') {
      const info = JSON.parse(await readFile(old.identity));
      if (kind === 'secret') info.signSk = info.signSk.slice(2);
      else info.signPk = 'x'.repeat(64);
      await writeFile(old.identity, JSON.stringify(info));
    }
    const backup = await openBackup(await pack(root, old), passphrase);
    await assert.rejects(restore(backup, fresh), /bridge pairing data|bridge file type/);
  }
  assert.deepEqual(await readdir(fresh.maintenance), []);
  assert.equal(JSON.parse(await readFile(join(fresh.bridge, 'config.json'))).bridge.username, freshUsername);
  assert(identity.equals(await readFile(fresh.identity)));
  assert.equal(await readFile(join(fresh.bridge, 'persist/pairing.json'), 'utf8'), 'fresh');
});

test('bridge identity accepts HAP hyphens and rejects malformed usernames', async t => {
  const root = await mkdtemp(join(tmpdir(), 'starnest-backup-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const fresh = await hub(root, 'fresh'), invalid = await hub(root, 'invalid', 'abcdefgh');
  await assert.rejects(restore(await openBackup(await pack(root, invalid), passphrase), fresh), /no Starnest bridge configuration/);
  const old = await hub(root, 'old', '02-00-00-00-00-ab');
  await restore(await openBackup(await pack(root, old), passphrase), fresh);
  assert((await readFile(join(fresh.bridge, 'persist/AccessoryInfo.02-00-00-00-00-AB.json'))).equals(await readFile(old.identity)));
});

test('a late staging failure leaves every original in place', async t => {
  const root = await mkdtemp(join(tmpdir(), 'starnest-backup-'));
  t.after(() => rm(root, {recursive:true, force:true}));
  const old = await hub(root, 'old'), fresh = await hub(root, 'fresh');
  const backup = await openBackup(await pack(root, old), passphrase);
  await writeFile(join(root, 'fresh/share'), 'blocks the public certificate directory');
  beforeRename(t, () => assert.fail('No files should be swapped until staging finishes'));
  await assert.rejects(restore(backup, fresh), {code:'EEXIST'});
  assert.deepEqual(await readdir(fresh.maintenance), []);
  assert(!(await readdir(join(root, 'fresh'), {recursive:true})).some(name => name.includes('.restoring-')));
  assert.equal(await readFile(join(fresh.bridge, 'persist/pairing.json'), 'utf8'), 'fresh');
});

for (const failRollback of [false, true]) {
  test(failRollback ? 'failed rollback keeps services stopped and originals recoverable' :
    'a late swap failure restores all originals before restarting services', async t => {
    const root = await mkdtemp(join(tmpdir(), 'starnest-backup-'));
    t.after(() => rm(root, {recursive:true, force:true}));
    const old = await hub(root, 'old'), fresh = await hub(root, 'fresh');
    await mkdir(join(old.bridge, 'accessories'));
    await writeFile(join(fresh.portal, 'devices.json'), '[{"serial":"prior"}]');
    const backup = await openBackup(await pack(root, old), passphrase);
    let attempts = 0;
    const cert = join(fresh.tls, 'cert.pem');
    const priorCert = await readFile(cert), priorKey = await readFile(join(fresh.tls, 'key.pem'));
    beforeRename(t, (_from, to) => {
      if (to === cert && (++attempts === 1 || failRollback)) throw Error('synthetic certificate swap failure');
    });
    const actions = [];
    await assert.rejects(restoreWithServices(backup, fresh, (...args) => actions.push(args)),
      failRollback ? /Rollback failed.*before-restore-/ : /synthetic certificate swap failure/);
    assert.equal(attempts, 2);
    assert.deepEqual(actions, failRollback ? [stop] : [stop, start]);
    assert.deepEqual((await readdir(fresh.bridge)).sort(), ['config.json', 'persist']);
    assert.equal(JSON.parse(await readFile(join(fresh.bridge, 'config.json'))).bridge.username, freshUsername);
    assert.equal(await readFile(join(fresh.bridge, 'persist/pairing.json'), 'utf8'), 'fresh');
    assert.equal(await readFile(join(fresh.portal, 'video-security.json'), 'utf8'), JSON.stringify(security('fresh')));
    assert.equal(await readFile(join(fresh.portal, 'devices.json'), 'utf8'), '[{"serial":"prior"}]');
    assert.equal(await readFile(join(fresh.portal, 'sessions.json'), 'utf8'), 'private-session');
    assert.equal(await readFile(join(fresh.portal, 'recovery-code.json'), 'utf8'), '{"label":"fresh"}');
    assert.ok(priorKey.equals(await readFile(join(fresh.tls, 'key.pem'))));
    const [previous] = await readdir(fresh.maintenance);
    assert.ok(priorCert.equals(await readFile(join(fresh.maintenance, previous, 'tls/cert.pem'))));
    const remaining = (await readdir(fresh.tls)).filter(name => name.startsWith('.restoring-'));
    assert.equal(remaining.length, failRollback ? 1 : 0);
    const original = failRollback ? join(fresh.tls, remaining[0], 'original') : cert;
    assert.ok(priorCert.equals(await readFile(original)));
  });
}

test('short passphrases are refused', () => {
  assert.equal(validPassphrase('elevenchars'), false);
  assert.equal(validPassphrase('twelve chars'), true);
  assert.equal(validPassphrase(undefined), false);
});
