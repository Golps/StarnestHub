import {readFile, rename, unlink} from 'node:fs/promises';
import {createHash, timingSafeEqual, randomBytes} from 'node:crypto';
import {join} from 'node:path';
// A short-lived code is created only by a local root administrator. Consuming it
// is atomic: concurrent attempts can never both obtain the recovery grant.
export async function consumeRecoveryCode(stateDir, code, now = Date.now()) {
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code)) return false;
  const path = join(stateDir, 'recovery-code.json');
  let data;
  try {
    data = JSON.parse(await readFile(path, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
  if (
    !Number.isFinite(data.expires) ||
    data.expires <= now ||
    data.expires > now + 15 * 60 * 1000 ||
    typeof data.digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(data.digest)
  )
    return false;
  const expected = Buffer.from(data.digest, 'hex'),
    actual = createHash('sha256').update(code).digest();
  if (!timingSafeEqual(expected, actual)) return false;
  const claimed = path + '.claimed-' + randomBytes(12).toString('hex');
  try {
    await rename(path, claimed);
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }

  // Re-read the claimed file so replacing the code concurrently cannot grant access.
  try {
    const taken = JSON.parse(await readFile(claimed, 'utf8'));
    return taken.digest === data.digest && taken.expires === data.expires;
  } finally {
    await unlink(claimed).catch(() => {});
  }
}
