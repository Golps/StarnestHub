import {readFile, rename, unlink, writeFile} from 'node:fs/promises';

// Power can disappear at any moment on a small hub. Flush before the rename so
// a crash leaves either the previous file or the new one.
export async function writeState(file, data) {
  const temp = file + '.tmp';
  try {
    await writeFile(temp, data, {mode:0o600, flush:true});
    await rename(temp, file);
  } catch (error) {
    // Do not let a partial copy take the space that a full card is missing.
    await unlink(temp).catch(() => {});
    throw error;
  }
}

// For state the portal can rebuild. An unreadable file is set aside so that it
// cannot keep the whole portal from starting. Never use this for owner sign-in
// data: losing that must stay a visible failure.
export async function readRebuildable(file, fallback) {
  let text;
  try { text = await readFile(file, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
  try {
    const value = JSON.parse(text);
    if (Array.isArray(value) === Array.isArray(fallback) && value && typeof value === 'object') return value;
  } catch { /* Report below without quoting private contents. */ }
  await rename(file, file + '.unreadable');
  console.warn('Set aside an unreadable state file: ' + file);
  return fallback;
}
