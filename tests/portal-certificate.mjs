import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createPrivateKey, X509Certificate} from 'node:crypto';
import {copyFile, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import https from 'node:https';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import tls from 'node:tls';
import {certificateDetails} from '../portal/hub-health.mjs';

const script = new URL('../scripts/portal-certificate.sh', import.meta.url).pathname;
const address = '192.168.1.5', days = 86400000;

async function hub(t) {
  const dir = await mkdtemp(join(tmpdir(), 'starnest-certificate-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const file = name => join(dir, name);
  return {
    file, read: name => readFile(file(name), 'utf8'),
    run: (...args) => execFileSync('bash', [script, ...args], {encoding:'utf8', stdio:['ignore', 'pipe', 'pipe'],
      env:{...process.env, STARNEST_TLS_DIR:dir, STARNEST_PUBLIC_CERT:file('public.crt')}}),
    openssl: (...args) => execFileSync('openssl', args, {cwd:dir, stdio:'pipe'}),
    files: async () => Object.fromEntries(await Promise.all((await readdir(dir)).map(async name => [name, await readFile(file(name), 'utf8')]))),
  };
}
// The same commands as the installers of 1.0.0 and 1.1.0.
const original = (h, validity, ...extensions) => h.openssl('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256',
  '-sha256', '-nodes', '-days', String(validity), '-subj', '/CN=Starnest local portal',
  '-addext', 'subjectAltName=DNS:starnest.local,IP:' + address, ...extensions.flatMap(value => ['-addext', value]),
  '-keyout', 'key.pem', '-out', 'cert.pem');

// Connects like a device that trusts only the given certificate.
async function connects(h, ca, servername = 'starnest.local') {
  const server = https.createServer({key:await h.read('key.pem'), cert:await h.read('cert.pem')});
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  try {
    return await new Promise(done => {
      const socket = tls.connect({port:server.address().port, host:'127.0.0.1', ca, servername}, () => { socket.destroy(); done(true); });
      socket.on('error', () => done(false));
    });
  } finally { server.close(); }
}

test('a new hub gets an authority limited to its own names and a certificate Apple accepts', async t => {
  const h = await hub(t);
  h.run(address);
  const portal = new X509Certificate(await h.read('cert.pem')), authority = new X509Certificate(await h.read('authority.pem'));
  assert.equal(portal.checkHost('starnest.local'), 'starnest.local');
  assert.equal(portal.checkIP(address), address);
  assert.equal(portal.ca, false);
  assert(portal.keyUsage.includes('1.3.6.1.5.5.7.3.1'));
  assert(Date.parse(portal.validTo) - Date.parse(portal.validFrom) <= 825 * days);
  assert.equal(authority.ca, true);
  assert(await connects(h, await h.read('authority.pem')));
  assert.equal(await h.read('public.crt'), await h.read('authority.pem'));
  // A stolen authority key cannot vouch for another site.
  await writeFile(h.file('other.cnf'), 'subjectAltName=DNS:example.com\nextendedKeyUsage=serverAuth\n');
  h.openssl('req', '-new', '-key', 'key.pem', '-subj', '/CN=example.com', '-out', 'other.csr');
  h.openssl('x509', '-req', '-in', 'other.csr', '-CA', 'authority.pem', '-CAkey', 'authority-key.pem', '-days', '1',
    '-set_serial', '5', '-extfile', 'other.cnf', '-out', 'other.pem');
  assert.throws(() => h.openssl('verify', '-CAfile', 'authority.pem', 'other.pem'), /permitted subtree violation/);
});

test('a healthy certificate is left alone, and renewing it keeps devices connected', async t => {
  const h = await hub(t);
  h.run(address);
  const before = await h.files();
  h.run();
  assert.deepEqual(await h.files(), before);
  // Two months before it expires. The hub may be offline, so no address is given.
  await writeFile(h.file('short.cnf'), 'subjectAltName=DNS:starnest.local\nextendedKeyUsage=serverAuth\n');
  h.openssl('req', '-new', '-key', 'key.pem', '-subj', '/CN=starnest.local', '-out', 'short.csr');
  h.openssl('x509', '-req', '-in', 'short.csr', '-CA', 'authority.pem', '-CAkey', 'authority-key.pem', '-days', '59',
    '-set_serial', '5', '-extfile', 'short.cnf', '-out', 'cert.pem');
  h.run();
  const renewed = new X509Certificate(await h.read('cert.pem'));
  assert(Date.parse(renewed.validTo) - Date.now() > 300 * days);
  assert.equal(renewed.checkIP(address), address);
  assert.equal(await h.read('authority.pem'), before['authority.pem']);
  assert(await connects(h, before['authority.pem']));
});

test('a hub from 1.0.0 is upgraded without disturbing devices that trust it', async t => {
  const h = await hub(t);
  original(h, 200);
  const old = await h.read('cert.pem'), oldKey = await h.read('key.pem');
  h.run(address);
  assert(await connects(h, old));
  assert(await connects(h, await h.read('authority.pem')));
  const details = certificateDetails(await h.read('cert.pem'), await h.read('authority.pem'));
  assert.equal(details.fingerprint, new X509Certificate(await h.read('authority.pem')).fingerprint256);
  assert(details.previousExpires > Date.now() && details.previousExpires <= Date.parse(new X509Certificate(old).validTo));
  // The old key could vouch for any site on those devices, so nothing may keep it.
  for (const text of Object.values(await h.files())) assert(!text.includes(oldKey.split('\n')[1]));
  const settled = await h.files();
  h.run();
  assert.deepEqual(await h.files(), settled);
});

test('a certificate from 1.1.0 stays until shortly before it expires', async t => {
  const h = await hub(t);
  const extensions = ['extendedKeyUsage=serverAuth'];
  original(h, 200, ...extensions);
  const cert = await h.read('cert.pem');
  h.run(address);
  assert.equal(await h.read('cert.pem'), cert);
  assert.equal(await h.read('public.crt'), cert);
  await assert.rejects(h.read('authority.pem'), {code:'ENOENT'});
  original(h, 20, ...extensions);
  h.run(address);
  assert(await connects(h, await h.read('authority.pem')));
});

test('an interrupted change is finished on the next run', async t => {
  const h = await hub(t);
  original(h, 200);
  const old = await h.read('cert.pem');
  await copyFile(h.file('cert.pem'), h.file('old.pem'));
  await copyFile(h.file('key.pem'), h.file('old-key.pem'));
  h.run(address);
  // Power was lost before the new certificate, then between its key and the certificate.
  for (const names of [['cert', 'key'], ['cert']]) {
    for (const name of names) await copyFile(h.file(name === 'cert' ? 'old.pem' : 'old-key.pem'), h.file(name + '.pem'));
    h.run();
    assert(new X509Certificate(await h.read('cert.pem')).checkPrivateKey(createPrivateKey(await h.read('key.pem'))));
    assert(await connects(h, old));
    assert(await connects(h, await h.read('authority.pem')));
  }
});

test('starting over drops every earlier identity', async t => {
  const h = await hub(t);
  original(h, 200);
  const old = await h.read('cert.pem');
  h.run(address);
  const authority = await h.read('authority.pem');
  assert.match(h.run('--renew', address), /new identity[^]*sha256 Fingerprint/i);
  assert.equal(await connects(h, old), false);
  assert.equal(await connects(h, authority), false);
  assert(await connects(h, await h.read('authority.pem')));
});
