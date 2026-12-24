import {createCipheriv, createDecipheriv, randomBytes, scrypt} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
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

export async function* sealBackup({passphrase, version, stateDir, tlsKey, tlsCert, archive, now = Date.now()}) {
  const files = {};
  for (const name of portalFiles) files[name] = await optional(join(stateDir, name));
  const header = Buffer.from(JSON.stringify({
    version, created:new Date(now).toISOString(), portal:files,
    tls:{key:(await readFile(tlsKey)).toString('base64'), cert:(await readFile(tlsCert)).toString('base64')},
  }));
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
