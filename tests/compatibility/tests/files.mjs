// Node's permission mode rejects fsync even inside an allowed tree and cp()
// stats parents all the way up to /. Keep the permission boundary in place.
// Only crash durability and the implementation of recursive copying are out
// of scope. Real files, renames, validation and ownership changes are retained.
import fs from 'node:fs/promises';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const write = fs.writeFile;
fs.writeFile = (path, data, opts) =>
  write(path, data, opts?.flush === true ? {...opts,flush:false} : opts);

async function copy(source, target, opts) {
  const info = await fs.lstat(source);
  if (info.isFile()) return fs.copyFile(source, target);
  assert.ok(info.isDirectory() && opts.recursive, 'Only fixture files and directories may be copied');
  await fs.mkdir(target, {mode: info.mode & 0o777});
  for (const entry of await fs.readdir(source)) {
    await copy(join(source,entry), join(target,entry), opts);
  }
}
fs.cp = copy;
