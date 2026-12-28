import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {MediaEngine} from '../runtime/media-engine.mjs';

const camera = 'a'.repeat(64);
const MiB = 1024 * 1024;
const reserve = 5_000_000_000 + 256 * MiB;
const clip = (n, start = n) => ({
  id: n.toString(16).padStart(32, '0'), cameraId: camera,
  startedAt: start, endedAt: start + 1000, bytes: 4, storageBytes: 7,
  categories: n % 2 ? ['person'] : ['animal'], mode: 'events',
});

test('warm pages and accounting reuse metadata without sharing mutable page arrays', async t => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'starnest-pages-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  const engine = new MediaEngine({test: true, recordingsDir: dir});
  for (let i = 0; i < 120; i++) {
    const row = clip(i, Math.floor(i / 3));
    engine.clips.set(row.id, row);
  }
  const first = engine.list();
  assert.equal(first.clips.length, 30);
  assert.equal(first.nextCursor, clip(90).id);
  assert.equal(engine.clipBytes(), 840);
  first.clips.reverse();
  const scans = t.mock.method(engine.clips, 'values');
  assert.equal(engine.list().clips[0].id, clip(119).id);
  assert.equal(engine.list({cursor: first.nextCursor}).clips[0].id, clip(89).id);
  assert.equal(engine.list({limit: 99}).clips.length, 50);
  assert.equal(engine.clipBytes(), 840);
  assert.equal(scans.mock.callCount(), 0);

  const query = {camera, category: ['person'], from: 38, until: 40};
  assert.deepEqual(engine.list(query).clips.map(c => c.id), [119,117,115].map(n => clip(n).id));
  for (const cursor of [clip(118).id, clip(121).id])
    assert.deepEqual(engine.list({...query,cursor}).clips, []);
  assert.equal(engine.list({...query, cursor: clip(117).id}).nextCursor, null);

  // Delete and publish between reads. A size-only cache would miss this.
  await engine.removeClip(clip(119).id);
  const pending = join(dir, 'pending');
  await fs.mkdir(pending);
  await fs.writeFile(join(pending, 'output.mp4'), 'test');
  const replacement = {...clip(121,39), storageBytes: 4};
  await engine.publishClip(pending, replacement);
  const result = engine.list(query);
  assert.equal(result.revision, 2);
  assert.deepEqual(result.clips.map(c => c.id), [121,117,115].map(n => clip(n).id));
  assert.equal(engine.clipBytes(), 837);
  assert.deepEqual(engine.list({cursor: clip(119).id}).clips, []);
});

test('idle retention rechecks time, live job bytes and disk space without scanning unchanged clips', async t => {
  let free = reserve + 1, now = 86_400_000;
  const disk = t.mock.method(fs, 'statfs', async () => ({bavail: free, bsize: 1}));
  syncBuiltinESMExports();
  t.after(() => { disk.mock.restore(); syncBuiltinESMExports(); });
  t.mock.method(Date, 'now', () => now);
  const engine = new MediaEngine({test: true});
  const removed = [];
  engine.deleteFiles = async id => removed.push(id);
  engine.settings = {...engine.settings, retentionDays: 1, maxStorageGB: 1};
  // Equal starts retain insertion order for eviction, independently of UI order.
  for (const row of [clip(1,0), clip(2,0), clip(3,10), clip(4,20)]) engine.clips.set(row.id, row);
  engine.list();
  await engine.prune();
  const scans = t.mock.method(engine.clips, 'values');
  await engine.prune();
  assert.equal(scans.mock.callCount(), 0);
  assert.equal(disk.mock.callCount(), 2);
  assert.deepEqual(removed, []);

  free = reserve;
  await engine.prune();
  assert.deepEqual(removed, [clip(1).id]);
  free = reserve + 1;
  engine.clipBytes();
  engine.jobs.set('in-progress', {bytes: 1_000_000_000 - 256 * MiB - 21});
  await engine.prune();
  assert.deepEqual(removed, [clip(1).id, clip(2).id]);
  engine.jobs.clear();
  await engine.prune();
  now += 1010;
  await engine.prune();
  assert.deepEqual(removed, [clip(1).id, clip(2).id, clip(3).id]);
  assert.equal(engine.clipBytes(), 7);
});
