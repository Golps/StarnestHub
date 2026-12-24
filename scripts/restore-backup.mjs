// Put a downloaded Starnest backup onto a freshly installed hub.
// Run as root: sudo /opt/homebridge/bin/node /opt/starnest/scripts/restore-backup.mjs FILE
import {execFileSync} from 'node:child_process';
import {chmod, chown, cp, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {basename, join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {Writable} from 'node:stream';
import {openBackup, portalFiles} from '../portal/backup.mjs';

const bridgeItems = ['config.json', 'auth.json', 'persist', 'accessories'];
const defaults = {
  bridge:'/var/lib/homebridge', portal:'/var/lib/starnest-portal', tls:'/etc/starnest/tls',
  publicCertificate:'/usr/local/share/starnest/portal.crt', maintenance:'/var/lib/starnest-maintenance',
};

async function regular(path) {
  const info = await lstat(path);
  if (info.isDirectory()) {
    for (const name of await readdir(path)) await regular(join(path, name));
  } else if (!info.isFile()) throw Error('The backup contains an unexpected file type.');
}
async function exists(path) {
  try { await lstat(path); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}
async function own(path, {uid, gid}) {
  await chown(path, uid, gid);
  if ((await lstat(path)).isDirectory()) for (const name of await readdir(path)) await own(join(path, name), {uid, gid});
}

// Everything is checked before the first change. Existing files are kept in `previous`.
export async function restore(backup, paths = defaults, now = Date.now()) {
  const work = await mkdtemp(join(paths.maintenance, 'restore-'));
  try {
    const archive = join(work, 'bridge.tar.gz'), bridge = join(work, 'bridge');
    await writeFile(archive, backup.archive, {mode:0o600});
    await mkdir(bridge);
    execFileSync('tar', ['-xzf', archive, '-C', bridge, '--no-same-owner', '--no-same-permissions'], {stdio:'pipe'});
    const storage = join(bridge, 'storage');
    await regular(storage);
    const config = JSON.parse(await readFile(join(storage, 'config.json'), 'utf8'));
    const ui = config.platforms?.find(row => row.platform === 'config');
    if (!config.bridge?.username || !config.bridge?.pin || !ui) throw Error('The backup has no Starnest bridge configuration.');
    ui.host = '127.0.0.1';
    await writeFile(join(storage, 'config.json'), JSON.stringify(config, null, 2) + '\n');
    const security = Buffer.from(backup.portal['video-security.json'] || '', 'base64').toString();
    if (security) JSON.parse(security);

    const previous = join(paths.maintenance, 'before-restore-' + new Date(now).toISOString().replace(/[:.]/g, '-'));
    await mkdir(previous, {mode:0o700});
    const replace = async (source, target, owner, mode) => {
      if (await exists(target)) {
        await mkdir(join(previous, basename(join(target, '..'))), {recursive:true});
        await cp(target, join(previous, basename(join(target, '..')), basename(target)), {recursive:true, preserveTimestamps:true});
      }
      const staged = target + '.restoring';
      await rm(staged, {recursive:true, force:true});
      await cp(source, staged, {recursive:true});
      await own(staged, owner);
      if (mode) await chmod(staged, mode);
      await rm(target, {recursive:true, force:true});
      await rename(staged, target);
    };
    const bridgeOwner = await lstat(paths.bridge), portalOwner = await lstat(paths.portal), tlsOwner = await lstat(paths.tls);
    for (const name of bridgeItems)
      if (await exists(join(storage, name))) await replace(join(storage, name), join(paths.bridge, name), bridgeOwner);
    const place = async (name, value, target, owner, mode) => {
      const source = join(work, name);
      await writeFile(source, Buffer.from(value, 'base64'), {mode:0o600});
      await replace(source, target, owner, mode);
    };
    for (const name of portalFiles)
      if (backup.portal[name]) await place(name, backup.portal[name], join(paths.portal, name), portalOwner, 0o600);
    // Keep the same identity so that trusted devices and passkeys go on working.
    await place('key.pem', backup.tls.key, join(paths.tls, 'key.pem'), tlsOwner, 0o640);
    await place('cert.pem', backup.tls.cert, join(paths.tls, 'cert.pem'), tlsOwner, 0o644);
    await mkdir(join(paths.publicCertificate, '..'), {recursive:true});
    await place('portal.crt', backup.tls.cert, paths.publicCertificate, {uid:tlsOwner.uid, gid:tlsOwner.uid}, 0o644);
    return previous;
  } finally { await rm(work, {recursive:true, force:true}); }
}

function askPassphrase() {
  let muted = false;
  const output = new Writable({write(chunk, _encoding, done) { if (!muted) process.stdout.write(chunk); done(); }});
  const prompt = createInterface({input:process.stdin, output, terminal:process.stdin.isTTY === true});
  return new Promise(done => {
    prompt.question('Backup passphrase: ', value => { prompt.close(); process.stdout.write('\n'); done(value); });
    muted = true;
  });
}

async function main() {
  const [file] = process.argv.slice(2);
  if (process.getuid() !== 0 || !file) throw Error('Run as root with the path to a Starnest backup file.');
  const handle = await open(resolve(file));
  let data;
  try {
    if ((await handle.stat()).size > 256 * 1024 * 1024) throw Error('This backup is larger than expected.');
    data = await handle.readFile();
  } finally { await handle.close(); }
  const backup = await openBackup(data, await askPassphrase());
  console.log(`Backup from ${backup.created}, Starnest ${backup.version}.`);
  console.log('Turn off the old hub first. Two hubs with one Apple Home identity interfere with each other.');
  const service = (...args) => execFileSync('systemctl', args, {stdio:'inherit'});
  await mkdir(defaults.maintenance, {recursive:true, mode:0o700});
  // homebridge.service rewrites its files on exit, so stop it before replacing them.
  service('stop', 'starnest-connectivity.timer', 'starnest-portal', 'homebridge');
  try {
    console.log('Previous files kept in ' + await restore(backup));
  } finally {
    service('start', 'homebridge', 'starnest-portal', 'starnest-connectivity.timer');
    service('restart', 'starnest-bridge-auth.service');
  }
  console.log('Restored. Sign in at https://starnest.local with the passkey you already use.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch(error => { console.error('Restore stopped: ' + error.message); process.exitCode = 1; });
