import {open} from 'node:fs/promises';
import {constants} from 'node:fs';
export async function readBridgeToken({
  path = process.env.STARNEST_BRIDGE_TOKEN_PATH || '/run/starnest-bridge-auth/token.json',
  expectedOwner = process.getuid?.() ?? 0,
  now = Date.now(),
} = {}) {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || ![0, expectedOwner].includes(info.uid) || (info.mode & 0o037) !== 0 || info.size > 4096)
      throw Error('Invalid local bridge authorization file.');
    const saved = JSON.parse(await handle.readFile('utf8'));
    const pieces = String(saved.token).split('.');
    if (pieces.length !== 3) throw Error('Invalid bridge token.');
    const header = JSON.parse(Buffer.from(pieces[0], 'base64url')),
      claims = JSON.parse(Buffer.from(pieces[1], 'base64url'));
    if (
      header.alg !== 'HS256' ||
      claims.service !== 'starnest-local-portal' ||
      claims.admin !== true ||
      !Number.isFinite(claims.exp) ||
      !Number.isFinite(claims.iat) ||
      claims.exp * 1000 <= now + 5000 ||
      claims.iat * 1000 > now + 10000 ||
      claims.exp - claims.iat > 300
    )
      throw Error('Local bridge authorization is unavailable.');
    return saved.token;
  } finally {
    await handle.close();
  }
}
