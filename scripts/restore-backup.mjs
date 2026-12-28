// Put a downloaded Starnest backup onto a freshly installed hub.
// Run as root: sudo /opt/homebridge/bin/node /opt/starnest/scripts/restore-backup.mjs FILE
import {execFileSync} from 'node:child_process';
import {chmod, chown, cp, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile} from 'node:fs/promises';
import {basename, dirname, join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {Writable} from 'node:stream';
import {authorityFiles, checkPortalTLS, openBackup, portalFiles} from '../portal/backup.mjs';

const bridgeItems = ['config.json', 'auth.json', 'persist', 'accessories'];
const defaults = {
  bridge:'/var/lib/homebridge', portal:'/var/lib/starnest-portal', tls:'/etc/starnest/tls',
  publicCertificate:'/usr/local/share/starnest/portal.crt', maintenance:'/var/lib/starnest-maintenance',
  lock:'/run/lock/starnest-install.lock',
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

// HAP's storage key removes colons and preserves hyphens. A child bridge can
// have its own valid keys even when the main bridge's record is missing.
async function checkIdentity(storage, username) {
  const id = username.replaceAll(':', '').toUpperCase();
  const file = join(storage, 'persist', 'AccessoryInfo.' + id + '.json');
  let info;
  try {
    if ((await lstat(file)).isFile()) info = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    // Do not expose key material from a JSON parse error.
    if (!(error instanceof SyntaxError) && !['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
  }
  if (typeof info?.signSk !== 'string' || !/^[0-9a-f]{128}$/i.test(info.signSk) ||
      typeof info?.signPk !== 'string' || !/^[0-9a-f]{64}$/i.test(info.signPk))
    throw Error('The backup has missing or invalid main bridge pairing data.');
}

// Homebridge decides whether setup is complete from auth.json, including on
// passkey-only hubs. Never retain an unrelated administrator as a fallback.
async function checkAdministrator(storage) {
  let users;
  try {
    users = JSON.parse(await readFile(join(storage, 'auth.json'), 'utf8'));
  } catch (error) {
    if (!(error instanceof SyntaxError) && error.code !== 'ENOENT') throw error;
  }
  if (!Array.isArray(users) || !users.some(user =>
    user?.admin === true && typeof user.username === 'string' && user.username.length > 0))
    throw Error('The backup has missing or invalid Homebridge administrator data.');
}

function checkPortal(portal) {
  if (!portal || typeof portal !== 'object' || Array.isArray(portal)) throw Error('Invalid portal backup.');
  for (const name of portalFiles) {
    if (!Object.hasOwn(portal, name)) continue; // Older or password-only backups can omit optional files.
    const encoded = portal[name];
    if (typeof encoded !== 'string' || !encoded || Buffer.from(encoded, 'base64').toString('base64') !== encoded)
      throw Error('Invalid portal backup file ' + name);
  }
  if (!Object.hasOwn(portal, 'video-security.json')) return;
  // Match the startup checks in portal/video-security.mjs without printing private JSON.
  let saved;
  try {
    const bytes = Buffer.from(portal['video-security.json'], 'base64');
    saved = JSON.parse(new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(bytes));
  } catch { throw Error('Unreadable portal sign-in data.'); }
  if (saved?.version !== 1 || typeof saved.userId !== 'string' || !Array.isArray(saved.credentials) ||
      !['icloud', 'google', 'security-key'].every(key => typeof saved.providers?.[key] === 'boolean'))
    throw Error('Invalid portal sign-in data.');
}

class RecoveryRequired extends AggregateError {}

// Keep each original on its own filesystem until every replacement succeeds.
async function commit(items, previous) {
  const changed = [];
  try {
    for (const item of items) {
      if (item.original) await rename(item.target, item.original);
      changed.push(item);
      if (!item.staged) continue; // Retirement. Rollback still has the displaced original.
      await rename(item.staged, item.target);
      item.installed = true;
    }
  } catch (failure) {
    const errors = [failure];
    for (const item of changed.reverse()) {
      try {
        if (item.installed) await rename(item.target, item.staged);
        if (item.original) await rename(item.original, item.target);
      } catch (error) {
        item.keep = true;
        errors.push(error);
      }
    }
    if (errors.length > 1) throw new RecoveryRequired(errors,
      'Rollback failed. Keep services stopped and recover the previous files from ' + previous);
    throw failure;
  }
}

export async function restore(backup, paths = defaults, now = Date.now()) {
  checkPortalTLS(backup.tls);
  const work = await mkdtemp(join(paths.maintenance, 'restore-'));
  const items = [];
  try {
    const archive = join(work, 'bridge.tar.gz'), bridge = join(work, 'bridge');
    await writeFile(archive, backup.archive, {mode:0o600});
    await mkdir(bridge);
    execFileSync('tar', ['-xzf', archive, '-C', bridge, '--no-same-owner', '--no-same-permissions'], {stdio:'pipe'});
    const storage = join(bridge, 'storage');
    await regular(storage);
    const entries = new Map((await readdir(storage, {withFileTypes:true})).map(entry => [entry.name, entry]));
    if (!entries.get('config.json')?.isFile() ||
        (entries.has('auth.json') && !entries.get('auth.json').isFile()) ||
        (entries.has('accessories') && !entries.get('accessories').isDirectory()))
      throw Error('The backup has an unexpected bridge file type.');
    const config = JSON.parse(await readFile(join(storage, 'config.json'), 'utf8'));
    const ui = config.platforms?.find(row => row.platform === 'config');
    const username = config.bridge?.username;
    if (typeof username !== 'string' || !/^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(username) || !config.bridge.pin || !ui)
      throw Error('The backup has no Starnest bridge configuration.');
    await checkIdentity(storage, username);
    await checkAdministrator(storage);
    ui.host = '127.0.0.1';
    await writeFile(join(storage, 'config.json'), JSON.stringify(config, null, 2) + '\n');
    checkPortal(backup.portal);

    const previous = join(paths.maintenance, 'before-restore-' + new Date(now).toISOString().replace(/[:.]/g, '-'));
    const snapshot = join(work, 'previous');
    await mkdir(snapshot, {mode:0o700});
    const stage = async (source, target, owner, mode) => {
      const present = await exists(target);
      if (!source && !present) return;
      const dir = await mkdtemp(join(dirname(target), '.restoring-'));
      const item = {dir, target};
      items.push(item);
      if (present) {
        const saved = join(snapshot, basename(dirname(target)));
        await mkdir(saved, {recursive:true});
        await cp(target, join(saved, basename(target)), {recursive:true, preserveTimestamps:true});
        item.original = join(dir, 'original');
      }
      if (!source) return;
      item.staged = join(dir, 'new');
      await cp(source, item.staged, {recursive:true});
      await own(item.staged, owner);
      if (mode) await chmod(item.staged, mode);
    };
    const bridgeOwner = await lstat(paths.bridge), portalOwner = await lstat(paths.portal), tlsOwner = await lstat(paths.tls);
    // Only the optional accessories cache can be absent after validation.
    // An unrelated destination cache must not be paired with the new identity.
    for (const name of bridgeItems)
      await stage(entries.has(name) ? join(storage, name) : null, join(paths.bridge, name), bridgeOwner);
    const place = async (name, value, target, owner, mode) => {
      const source = join(work, name);
      await writeFile(source, Buffer.from(value, 'base64'), {mode:0o600});
      await stage(source, target, owner, mode);
    };
    // Retire destination-only state in the same transaction as the identity swap.
    // Neither hub's remembered sign-ins or recovery codes should survive the move.
    for (const name of portalFiles) {
      const target = join(paths.portal, name);
      if (Object.hasOwn(backup.portal, name)) await place(name, backup.portal[name], target, portalOwner, 0o600);
      else await stage(null, target);
    }
    for (const name of ['sessions.json', 'recovery-code.json']) await stage(null, join(paths.portal, name));
    // Keep the same identity so that trusted devices and passkeys go on working.
    await place('key.pem', backup.tls.key, join(paths.tls, 'key.pem'), tlsOwner, 0o640);
    await place('cert.pem', backup.tls.cert, join(paths.tls, 'cert.pem'), tlsOwner, 0o644);
    await mkdir(dirname(paths.publicCertificate), {recursive:true});
    for (const [name, file] of Object.entries(authorityFiles)) {
      const target = join(paths.tls, file);
      if (backup.tls[name]) await place(file, backup.tls[name], target, tlsOwner, name === 'authorityKey' ? 0o640 : 0o644);
      else await stage(null, target);
    }
    await place('portal.crt', backup.tls.authority || backup.tls.cert, paths.publicCertificate, {uid:tlsOwner.uid, gid:tlsOwner.uid}, 0o644);
    await rename(snapshot, previous);
    await commit(items, previous);
    return previous;
  } finally {
    // Never discard a displaced original or mask a rollback failure with a cleanup error.
    for (const dir of [work, ...items.filter(item => !item.keep).map(item => item.dir)]) {
      try { await rm(dir, {recursive:true, force:true}); }
      catch (error) { console.warn('Could not remove temporary restore files in ' + dir, error.message); }
    }
  }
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

export async function restoreWithServices(backup, paths, service) {
  // Reject an unusable portal identity before interrupting the bridge.
  // The standalone restore entry point checks again before staging files.
  checkPortalTLS(backup.tls);
  // Share the Linux installation lock with install.py and update.py. The
  // inherited descriptor refers to the same open file description, so Node
  // keeps the lock through the final restart even after flock exits.
  const lock = await open(paths.lock, 'a', 0o600);
  try {
    try {
      execFileSync('flock', ['-n', '-E', '75', '3'], {stdio:['ignore', 'ignore', 'pipe', lock.fd]});
    } catch (error) {
      if (error.status === 75) throw Error('An installation, update or restore is already in progress.');
      throw error;
    }
    return await replaceWhileStopped(backup, paths, service);
  } finally {
    await lock.close();
  }
}

async function replaceWhileStopped(backup, paths, service) {
  // Homebridge rewrites files on exit. Stop timers and in-flight checks that
  // could bring it back while the identity is being replaced.
  let previous, failure;
  try {
    // A failed stop can leave some units down. Restart the existing household
    // without attempting any file replacements in that case.
    service('stop', 'starnest-connectivity.timer', 'starnest-bridge-auth.timer',
      'starnest-connectivity.service', 'starnest-bridge-auth.service', 'starnest-portal.service', 'homebridge.service');
    previous = await restore(backup, paths);
  } catch (error) {
    if (error instanceof RecoveryRequired) throw error;
    failure = error;
  }
  try {
    service('start', 'homebridge.service', 'starnest-bridge-auth.service', 'starnest-portal.service',
      'starnest-bridge-auth.timer', 'starnest-connectivity.timer');
  } catch (error) {
    if (failure) throw new AggregateError([failure, error], failure.message + ' Services could not restart.');
    throw Error('Files restored, but services could not restart. Previous files kept in ' + previous, {cause:error});
  }
  if (failure) throw failure;
  return previous;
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
  console.log('Previous files kept in ' + await restoreWithServices(backup, defaults, service));
  console.log('Restored. Sign in at https://starnest.local the way you already do.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main().catch(error => { console.error('Restore stopped: ' + error.message); process.exitCode = 1; });
