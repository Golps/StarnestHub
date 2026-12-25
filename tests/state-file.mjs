import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Readable} from 'node:stream';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {writeState} from '../portal/state-file.mjs';
import {readJson} from '../runtime/media-common.mjs';

const request = (parts, type = 'application/json') => Object.assign(Readable.from(parts, {objectMode:false}), {headers:{'content-type':type}});

test('A failed write keeps the previous file and leaves nothing behind', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'starnest-state-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const file = join(dir, 'state.json');
  await writeState(file, 'first');
  await assert.rejects(writeState(file, {}));
  assert.equal(await readFile(file, 'utf8'), 'first');
  assert.deepEqual(await readdir(dir), ['state.json']);
});

test('Request bodies survive a split character and must be JSON objects', async () => {
  const data = Buffer.from('{"password":"pässwörd"}'), cut = data.indexOf('ä') + 1;
  assert.deepEqual(await readJson(request([data.subarray(0, cut), data.subarray(cut)])), {password:'pässwörd'});
  for (const text of ['null', '[]', '1', '{']) await assert.rejects(readJson(request([Buffer.from(text)])), {status:400});
  await assert.rejects(readJson(request([Buffer.from('{}')], 'text/plain')), {status:415});
  await assert.rejects(readJson(request([Buffer.from('{"a":"' + 'x'.repeat(99) + '"}')]), 50), {status:413});
});
