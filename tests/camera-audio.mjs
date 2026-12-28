import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The real decoder comes with the camera plugin. This one writes how many packets it has
// decoded, so a test can tell decoders apart and see when one started afresh.
const root = await mkdtemp(join(tmpdir(), 'starnest-audio-'));
test.after(() => rm(root, { recursive: true, force: true }));
await mkdir(join(root, 'node_modules/@evan/opus'), { recursive: true });
await writeFile(join(root, 'node_modules/@evan/opus/index.js'), `
globalThis.decodes = 0;
exports.Decoder = class {
  count = 0;
  decode(packet) {
    globalThis.decodes++;
    if (packet[1] === 0xff) throw new Error('corrupt');
    return new Uint8Array(3840).fill(++this.count);
  }
};`);
await cp(new URL('../runtime/camera-audio.mjs', import.meta.url), join(root, 'camera-audio.mjs'));
const { pcmFor, pcmLength, retainOpus, silence } = await import(pathToFileURL(join(root, 'camera-audio.mjs')));

const packet = (...bytes) => Buffer.from(bytes);
const wideband20ms = 9 << 3; // SILK, one 20 ms frame

test('a packet is kept without decoding it', () => {
  const datagram = packet(1, 2, wideband20ms, 7, 9);
  const kept = retainOpus(datagram.subarray(2));
  datagram.fill(0);
  assert.deepEqual(kept, packet(wideband20ms, 7, 9));
  assert.equal(globalThis.decodes, undefined, 'The decoder is not even loaded');
});

test('the duration of every packet type follows RFC 6716', () => {
  const ms = (config, code = 0, count = 0) => pcmLength(packet(config << 3 | code, count)) / 192;
  assert.deepEqual([0, 1, 2, 3].map(config => ms(config)), [10, 20, 40, 60]);
  assert.deepEqual([12, 13, 14, 15].map(config => ms(config)), [10, 20, 10, 20]);
  assert.deepEqual([28, 29, 30, 31].map(config => ms(config)), [2.5, 5, 10, 20]);
  assert.deepEqual([ms(1, 1), ms(1, 2), ms(1, 3, 3)], [40, 40, 60]);
  // No frames, more than 120 ms, no frame count, and nothing at all.
  assert.deepEqual([ms(1, 3, 0), ms(3, 3, 3), pcmLength(packet(3)), pcmLength(Buffer.alloc(0)), pcmLength()], [0, 0, 0, 0, 0]);
  assert.equal(retainOpus(packet(3)), undefined);
});

test('each output decodes with its own state', () => {
  const live = {}, recording = {};
  const packets = [1, 2, 3].map(n => retainOpus(packet(wideband20ms, n)));
  assert.deepEqual(packets.map(p => pcmFor(live, p)[0]), [1, 2, 3]);
  assert.deepEqual(packets.map(p => pcmFor(recording, p)[0]), [1, 2, 3]);
  assert.ok(Buffer.isBuffer(pcmFor(live, packets[0])));
});

test('muted sound is silent, equally long, and leaves nothing behind', () => {
  const output = {};
  const kept = retainOpus(packet(wideband20ms, 1));
  pcmFor(output, kept);
  const before = globalThis.decodes;
  const quiet = silence(kept);
  assert.deepEqual(quiet, Buffer.alloc(3840));
  assert.equal(pcmFor(output, quiet), quiet);
  assert.equal(globalThis.decodes, before);
  assert.equal(pcmFor(output, kept)[0], 1, 'Sound after a mute starts with a new decoder');
  assert.deepEqual(silence(Buffer.alloc(8, 1)), Buffer.alloc(8), 'Decoded sound keeps its own length');
});

test('a corrupt packet becomes silence of the same length', () => {
  const output = {};
  assert.deepEqual(pcmFor(output, retainOpus(packet(wideband20ms, 0xff))), Buffer.alloc(3840));
  assert.equal(pcmFor(output, retainOpus(packet(wideband20ms, 1)))[0], 1);
});
