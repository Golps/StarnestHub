import {createCipheriv, createDecipheriv, createPrivateKey, randomBytes, scrypt, X509Certificate} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {createSecureContext} from 'node:tls';
import {promisify} from 'node:util';

// File layout: MAGIC, 16-byte salt, 12-byte nonce, AES-256-GCM ciphertext, 16-byte tag.
// Plain text: 4-byte length, a JSON header of that length, then Homebridge's own backup archive.
const MAGIC = Buffer.from('STARNEST-BACKUP-1\n');
const prefix = MAGIC.length + 28;
// Kept to 16 MiB of memory: the portal service is limited to 96 MiB.
const cost = {N:2 ** 14, r:8, p:4, maxmem:32 * 1024 * 1024};
const derive = (passphrase, salt) => promisify(scrypt)(passphrase.normalize('NFC'), salt, 32, cost);
// Remembered sessions and recovery codes stay behind.
export const portalFiles = ['video-security.json', 'devices.json', 'photo-selection.json'];

export function validPassphrase(value) {
  return typeof value === 'string' && value.length >= 12 && value.length <= 256;
}

async function optional(path) {
  try { return (await readFile(path)).toString('base64'); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
}

// Beside the portal's own certificate. See scripts/portal-certificate.sh.
export const authorityFiles = {authority:'authority.pem', authorityKey:'authority-key.pem', previous:'previous.pem'};

// Renewal can swap the files between the two reads. Check the exact pair
// before export and again when restoring an older backup.
export function checkPortalTLS(tls) {
  try {
    const decode = value => {
      if (typeof value !== 'string' || !value) throw Error();
      const pem = Buffer.from(value, 'base64');
      if (pem.toString('base64') !== value) throw Error();
      return pem;
    };
    const key = decode(tls?.key), cert = decode(tls?.cert);
    // A TLS context alone can accept a key and certificate of different types.
    const portal = new X509Certificate(cert);
    if (!portal.checkPrivateKey(createPrivateKey(key))) throw Error();
    createSecureContext({key, cert, minVersion:'TLSv1.2'});
    // Backups made before 1.2.5, and hubs that keep their first certificate, have no authority.
    if (tls.authority || tls.authorityKey) {
      const authority = new X509Certificate(decode(tls.authority));
      if (!authority.checkPrivateKey(createPrivateKey(decode(tls.authorityKey))) || !portal.verify(authority.publicKey)) throw Error();
    }
    if (tls.previous) new X509Certificate(decode(tls.previous));
  } catch {
    throw Error('The portal certificate and key are missing, invalid or do not match.');
  }
}

export async function* sealBackup({passphrase, version, stateDir, tlsKey, tlsCert, archive, now = Date.now()}) {
  const files = {};
  for (const name of portalFiles) files[name] = await optional(join(stateDir, name));
  const tls = {key:(await readFile(tlsKey)).toString('base64'), cert:(await readFile(tlsCert)).toString('base64')};
  for (const [name, file] of Object.entries(authorityFiles)) {
    const data = await optional(join(dirname(tlsCert), file));
    if (data) tls[name] = data;
  }
  checkPortalTLS(tls);
  const header = Buffer.from(JSON.stringify({version, created:new Date(now).toISOString(), portal:files, tls}));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  const salt = randomBytes(16), nonce = randomBytes(12);
  const start = Buffer.concat([MAGIC, salt, nonce]);
  const cipher = createCipheriv('aes-256-gcm', await derive(passphrase, salt), nonce);
  cipher.setAAD(start);
  yield start;
  yield cipher.update(Buffer.concat([length, header]));
  for await (const chunk of archive) yield cipher.update(chunk);
  yield Buffer.concat([cipher.final(), cipher.getAuthTag()]);
}

export async function openBackup(data, passphrase) {
  if (data.length < prefix + 20 || !data.subarray(0, MAGIC.length).equals(MAGIC)) throw Error('This is not a Starnest backup.');
  const salt = data.subarray(MAGIC.length, MAGIC.length + 16);
  const decipher = createDecipheriv('aes-256-gcm', await derive(passphrase, salt), data.subarray(MAGIC.length + 16, prefix));
  decipher.setAAD(data.subarray(0, prefix));
  decipher.setAuthTag(data.subarray(-16));
  let plain;
  try { plain = Buffer.concat([decipher.update(data.subarray(prefix, -16)), decipher.final()]); }
  catch { throw Error('The passphrase is wrong or the backup is incomplete.'); }
  const length = plain.readUInt32BE(0);
  return {...JSON.parse(plain.subarray(4, 4 + length).toString()), archive:plain.subarray(4 + length)};
}
