// Exercise Starnest's exported backup/restore functions, never its service CLI.
// All archive entries are invented here. No hub paths or external backups are accepted.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {pathToFileURL} from 'node:url';

const dummy = () => randomBytes(24).toString('hex');
const cameraID = '530a71a2-8363-481a-ace8-a995ce23c43e';
const pairingFile = 'persist/AccessoryInfo.020000000011.json';

async function put(base, file, value) {
  const path = join(base, file);
  await mkdir(dirname(path), {recursive: true});
  await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value), {mode: 0o600});
  return path;
}

// Use boolean assertions for sensitive values. A failed comparison must never print them.
async function same(a, b, label) {
  assert.ok((await readFile(a)).equals(await readFile(b)), label + ' changed');
}

async function household(tmp, plugin, sealBackup, incomplete) {
  const source = join(tmp, 'source');
  const state = join(source, 'portal');
  const storage = join(source, 'storage');
  const paths = {
    bridge: join(tmp, 'homebridge'), portal: join(tmp, 'starnest-portal'),
    maintenance: join(tmp, 'maintenance'), tls: join(tmp, 'tls'),
    publicCertificate: join(tmp, 'public', 'portal.crt'),
  };
  for (const dir of [paths.bridge, paths.portal, paths.tls, paths.maintenance]) await mkdir(dir);

  const config = {
    bridge: {name: 'Fixture', username: '02:00:00:00:00:11', port: 51919, pin: '321-45-678'},
    platforms: [
      {platform: 'config', host: '0.0.0.0'},
      {platform: 'NestAccfactory', accounts: [{type: 'google', issueToken: 'https://test.invalid/', cookie: dummy()}],
       devices: [{serialNumber: 'CAM-TEST', starnestExposeMotion: true, starnestExposeLight: false},
                 {serialNumber: 'CAM-HIDDEN', exclude: true}]},
      {platform: 'Other', _bridge: {username: '02:00:00:00:00:22', port: 51920}},
    ],
  };
  if (incomplete) delete config.bridge.username;
  const paired = () => ({
    signSk: randomBytes(64).toString('hex'), signPk: randomBytes(32).toString('hex'),
    pairedClients: {testController: dummy()},
  });
  const bridgeData = {
    'auth.json': [{id: 1, username: 'testOwner', admin: true, hash: dummy()}],
    [pairingFile]: paired(),
    'persist/AccessoryInfo.020000000022.json': paired(),
    'persist/IdentifierCache.020000000011.json': {cache: {[cameraID]: 3, [cameraID + '|motion']: 7}},
    'accessories/cachedAccessories': [{UUID: cameraID, context: {serialNumber: 'CAM-TEST'}}],
  };
  await put(storage, 'config.json', config);
  for (const [name, value] of Object.entries(bridgeData)) await put(storage, name, value);
  // A restore must leave the installed package version to the installer.
  await put(storage, 'package.json', {dependencies: {'homebridge-nest-accfactory': '0.4.4'}});
  const installed = join('node_modules', 'homebridge-nest-accfactory', 'package.json');
  await put(paths.bridge, installed, await readFile(join(plugin, 'package.json'), 'utf8'));
  await put(paths.bridge, 'config.json', {name: 'prior'});
  await put(paths.bridge, pairingFile, {prior: true});
  await put(state, 'devices.json', [{id: cameraID, serial: 'CAM-TEST'}]);
  await put(state, 'photo-selection.json', {[cameraID]: 'fixture'});
  await put(state, 'video-security.json', {
    version: 1, userId: dummy(), passwordFallback: false,
    providers: {icloud: true, google: false, 'security-key': false},
    credentials: [{key: dummy(), id: dummy(), provider: 'icloud', publicKey: dummy(), counter: 1, label: 'Fixture'}],
  });
  for (const name of ['sessions.json', 'recovery.json', 'recovery-code.json', 'rtsp-auth.json'])
    await put(state, name, {test: dummy()});
  const tlsKey = join(source, 'key.pem'), tlsCert = join(source, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
    '-days', '1', '-subj', '/CN=starnest.local', '-keyout', tlsKey, '-out', tlsCert], {stdio:'pipe', timeout:5000});

  const archive = execFileSync('tar', ['-czf', '-', '-C', source, 'storage']);
  const passphrase = dummy();
  const chunks = [];
  for await (const part of sealBackup({
    passphrase, stateDir: state, tlsKey, tlsCert, version: '1.2.1',
    archive: [archive.subarray(0, 32), archive.subarray(32)],
  })) chunks.push(part);
  return {paths, source, storage, state, config, bridgeData, installed, passphrase, data: Buffer.concat(chunks)};
}

export async function run({root, starnest, plugin, check}) {
  const {sealBackup, openBackup} = await import(pathToFileURL(join(starnest, 'portal/backup.mjs')));
  const {restore} = await import(pathToFileURL(join(starnest, 'scripts/restore-backup.mjs')));

  async function probe(id, title, test, incomplete = false) {
    await check(id, title, async () => {
      const tmp = await mkdtemp(join(root, 'pairing-'));
      try {
        await test(await household(tmp, plugin, sealBackup, incomplete));
      } finally {
        await rm(tmp, {recursive: true, force: true});
      }
    });
  }

  await probe('pairing.restore', 'Encrypted restore preserves main and child identities, cached IDs and device choices',
    async ({paths, storage, config, bridgeData, installed, data, passphrase}) => {
      const backup = await openBackup(data, passphrase);
      const before = await restore(backup, paths);
      const result = JSON.parse(await readFile(join(paths.bridge, 'config.json'), 'utf8'));
      config.platforms[0].host = '127.0.0.1'; // The one expected configuration change.
      assert.ok(isDeepStrictEqual(result, config), 'Bridge config, credentials or overrides changed');
      for (const file of Object.keys(bridgeData))
        await same(join(storage, file), join(paths.bridge, file), file);
      await same(join(plugin, 'package.json'), join(paths.bridge, installed), 'Installed plugin');
      assert.ok(!(await readdir(paths.bridge)).includes('package.json'), 'Restored old dependency manifest');
      const old = join(before, 'homebridge');
      assert.ok(JSON.parse(await readFile(join(old, pairingFile), 'utf8')).prior, 'Prior pairing missing');
      assert.ok(JSON.parse(await readFile(join(old, 'config.json'), 'utf8')).name === 'prior', 'Prior config missing');
    });

  await probe('pairing.pilot', 'Roll back Google Home and modern mode without changing paired identities or local footage',
    async ({paths, storage, config, bridgeData, data, passphrase}) => {
      // Simulate what a later, separately approved experiment would leave on disk.
      // The encrypted source archive predates both choices. No helper signs in.
      const trial = structuredClone(config);
      const platform = trial.platforms[1];
      platform.accounts = [{name:'Trial',type:'googlehome',refreshToken:dummy(),
        deviceId:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',useHomeGraph:true}];
      platform.devices[0].modernCamera = true;
      await put(paths.bridge, 'config.json', trial);
      for (const [file, value] of Object.entries(bridgeData)) await put(paths.bridge, file, value);
      const sentinel = dummy();
      const clip = await put(dirname(paths.bridge), 'recordings/completed.mp4', sentinel);
      const previous = await restore(await openBackup(data, passphrase), paths);
      const read = async dir => JSON.parse(await readFile(join(dir, 'config.json'), 'utf8'));
      config.platforms[0].host = '127.0.0.1';
      assert.ok(isDeepStrictEqual(await read(paths.bridge), config), 'Pre-trial account or settings changed');
      assert.ok(isDeepStrictEqual(await read(join(previous, 'homebridge')), trial), 'Trial snapshot lost');
      for (const file of Object.keys(bridgeData))
        await same(join(storage, file), join(paths.bridge, file), file);
      assert.ok(await readFile(clip, 'utf8') === sentinel, 'Recording outside the restore set changed');
    });

  await probe('pairing.scope', 'Portable backup restores passkeys and portal TLS while excluding session and media state',
    async ({paths, source, state, data, passphrase}) => {
      const backup = await openBackup(data, passphrase);
      const files = ['devices.json', 'photo-selection.json', 'video-security.json'];
      assert.deepEqual(Object.keys(backup.portal).sort(), files);
      assert.deepEqual(Object.keys(backup).sort(), ['archive', 'created', 'portal', 'tls', 'version']);
      const prior = {};
      for (const name of ['sessions.json', 'recovery-code.json']) {
        prior[name] = dummy();
        await put(paths.portal, name, prior[name]);
      }
      const before = await restore(backup, paths);
      assert.deepEqual((await readdir(paths.portal)).sort(), files);
      for (const [name, old] of Object.entries(prior))
        assert.ok((await readFile(join(before, 'starnest-portal', name), 'utf8')) === old, 'Prior portal state missing');
      for (const file of files) {
        await same(join(state, file), join(paths.portal, file), file);
        assert.equal((await stat(join(paths.portal, file))).mode & 0o777, 0o600);
      }
      for (const file of ['key.pem', 'cert.pem']) await same(join(source, file), join(paths.tls, file), file);
      await same(join(source, 'cert.pem'), paths.publicCertificate, 'Public portal certificate');
    });

  await probe('pairing.integrity', 'Wrong passphrase and corrupted ciphertext fail before restoration',
    async ({paths, data, passphrase}) => {
      const damaged = Buffer.from(data);
      damaged[damaged.length - 20] ^= 1;
      await assert.rejects(openBackup(data, dummy()), /passphrase is wrong or the backup is incomplete/);
      await assert.rejects(openBackup(damaged, passphrase), /passphrase is wrong or the backup is incomplete/);
      const backup = await openBackup(data, passphrase);
      const prior = await readFile(join(paths.bridge, pairingFile));
      const key = execFileSync('openssl', ['genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048'],
        {stdio:'pipe', timeout:5000}).toString('base64');
      await assert.rejects(restore({...backup, tls:{...backup.tls, key}}, paths), /portal certificate and key/);
      assert.ok(prior.equals(await readFile(join(paths.bridge, pairingFile))));
      assert.deepEqual(await readdir(paths.maintenance), []);
    });

  await probe('pairing.invalid', 'Missing bridge username leaves existing config and pairing files untouched',
    async ({paths, data, passphrase}) => {
      const backup = await openBackup(data, passphrase);
      const read = name => readFile(join(paths.bridge, name));
      const config = await read('config.json'), pairing = await read(pairingFile);
      await assert.rejects(restore(backup, paths), /no Starnest bridge configuration/);
      assert.ok(config.equals(await read('config.json')) && pairing.equals(await read(pairingFile)));
      assert.deepEqual(await readdir(paths.maintenance), []);
    }, true);
}
