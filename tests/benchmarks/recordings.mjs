// Run from a Starnest checkout with node tests/benchmarks/recordings.mjs.
// Only synthetic metadata is used. No service, clip files or timers are started.
import assert from 'node:assert/strict';
import {mkdtemp, rm, statfs} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

// Use the checkout under test so the same script can measure a previous revision.
const {MediaEngine} = await import(pathToFileURL(resolve('runtime/media-engine.mjs')));
const dir = await mkdtemp(join(tmpdir(), 'starnest-bench-'));
try {
  const disk = await statfs(dir);
  assert.ok(disk.bavail * disk.bsize > 5_500_000_000, 'Use a temp volume above the free-space reserve');
  const engine = new MediaEngine({test: true, stateDir: dir, runDir: dir, recordingsDir: dir});
  engine.removeClip = () => assert.fail('Unexpected eviction during idle benchmark');
  const now = Date.now(), count = 20_000;
  const order = Array.from({length: count}, (_, i) => i);
  let seed = 7654321;
  for (let i = order.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  for (const i of order) {
    const id = i.toString(16).padStart(32, '0'), startedAt = now - i * 60_000;
    engine.clips.set(id, {
      id, startedAt, endedAt: startedAt + 60_000, cameraId: 'a'.repeat(64),
      mode: 'continuous', bytes: 7_920_000, storageBytes: 8_000_000, categories: [],
    });
  }
  const day = {from: now - 86_400_000, until: now + 1};
  const cursor = engine.list(day).nextCursor;
  assert.equal(engine.list({...day, cursor}).clips[0].startedAt, now - 30 * 60_000);
  assert.equal(engine.clipBytes(), count * 8_000_000);
  const cases = {
    idleTick: () => engine.tick(),
    status: () => engine.status(),
    coldLibrary: () => { engine.clipsRevision++; return engine.list(); },
    warmLibrary: () => engine.list(),
    coldDay: () => { engine.clipsRevision++; return engine.list(day); },
    nextPage: () => engine.list({...day, cursor}),
  };
  const results = {};
  for (const [name, run] of Object.entries(cases)) {
    const times = [];
    for (let i = 0; i < 70; i++) {
      const start = performance.now();
      await run();
      if (i >= 10) times.push((performance.now() - start) * 1000);
    }
    times.sort((a, b) => a - b);
    results[name] = {median_us: ((times[29] + times[30]) / 2).toFixed(2), p95_us: times[56].toFixed(2)};
  }
  assert.equal(engine.error, '');
  console.log(process.version, count, 'synthetic clips');
  console.table(results);
} finally {
  await rm(dir, {recursive: true, force: true});
}
